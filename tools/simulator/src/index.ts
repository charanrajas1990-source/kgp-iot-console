/**
 * DEVELOPMENT ONLY device simulator. Publishes to the local broker for every device in the sample
 * fleet (all 29 types), in the default message format.
 *
 *   pnpm sim                      every device every 15 s (with jitter)
 *   pnpm sim -- --interval 3      faster, for demos
 *
 * Scenarios, per device, through a small local control server (default http://127.0.0.1:3999):
 *   POST /scenario {"slug":"borewell-motor-01","mode":"offline"}
 *   modes: normal | offline | bad | alert | ignore-commands
 *   POST /unregistered            one message from a topic no device uses
 *   GET  /state                   current modes
 * Commands: legacy plain ON/OFF on devices/{slug}/telemetry/command (no reply, like the client's
 * firmware), JSON {commandId, action, expiresAt} on devices/{slug}/command with a reply on
 * devices/{slug}/status. Ignored entirely in mode "ignore-commands".
 */
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import mqtt from 'mqtt';
import { telemetryTopic } from '@kgp/shared';
import { SAMPLE_RAW } from '@kgp/shared/sample-fleet';
import { createFleet, payloadFor, step, type Mode, type SimDevice } from './fleet.ts';

export * from './fleet.ts';

async function main() {
  const { values: args } = parseArgs({
    options: {
      url: { type: 'string', default: process.env.MQTT_URL ?? 'mqtt://localhost:1883' },
      interval: { type: 'string', default: process.env.SIM_INTERVAL_SEC ?? '15' },
      control: { type: 'string', default: process.env.SIM_CONTROL_PORT ?? '3999' },
      ts: { type: 'boolean', default: false },
    },
  });
  if (process.env.APP_ENV === 'production') {
    console.error('The simulator cannot run with APP_ENV=production.');
    process.exit(1);
  }
  const intervalMs = Math.max(1, Number(args.interval)) * 1000;
  const fleet = createFleet();
  const bySlug = new Map(fleet.map((d) => [d.slug, d]));
  /** Reporting speeds the console asked for (interval commands). */
  const speeds = new Map<string, { ms: number; until?: number }>();
  const client = mqtt.connect(args.url!, { clientId: `kgp-simulator-${process.pid}`, clean: true });

  client.on('connect', () => {
    client.subscribe(['devices/+/telemetry/command', 'devices/+/command'], { qos: 0 });
    console.log(`[simulator] SIMULATED DATA — ${fleet.length} devices, ${new Set(fleet.map((d) => d.type.key)).size} types, every ${intervalMs / 1000} s → ${args.url}`);
  });
  client.on('error', (e) => console.error(`[simulator] ${e.message}`));

  client.on('message', (topic, buf) => {
    const parts = topic.split('/');
    const d = bySlug.get(parts[1] ?? '');
    if (!d || d.mode === 'offline' || d.mode === 'ignore-commands') return;
    const body = buf.toString();
    if (topic.endsWith('/telemetry/command')) {
      if (body === 'ON') d.outputOn = true;
      else if (body === 'OFF') d.outputOn = false;
      return; // legacy firmware sends no reply
    }
    try {
      const cmd = JSON.parse(body) as { commandId?: string; action?: string; expiresAt?: string; seconds?: number; forSec?: number; url?: string; version?: string; sha256?: string };
      if (!cmd.commandId) return;
      if (cmd.action === 'ota') { void update(d, cmd as UpdateCommand); return; }
      const expired = cmd.expiresAt ? Date.parse(cmd.expiresAt) < Date.now() : true;
      if (!expired) {
        if (cmd.action === 'on') d.outputOn = true;
        if (cmd.action === 'off') d.outputOn = false;
        if (cmd.action === 'interval' && Number(cmd.seconds) >= 5) {
          speeds.set(d.slug, { ms: Number(cmd.seconds) * 1000, ...(cmd.forSec ? { until: Date.now() + cmd.forSec * 1000 } : {}) });
        }
      }
      client.publish(`devices/${d.slug}/status`, JSON.stringify({ commandId: cmd.commandId, result: expired ? 'expired' : 'ok', output: d.outputOn ? 'on' : 'off' }), { qos: 0 });
    } catch { /* ignore malformed commands, like real firmware would */ }
  });

  interface UpdateCommand { commandId: string; url: string; version: string; sha256: string }
  /** What the starter code does: download with progress, check, restart, then report the new version. */
  async function update(d: SimDevice, cmd: UpdateCommand) {
    const say = (m: Record<string, unknown>) => client.publish(`devices/${d.slug}/status`, JSON.stringify({ commandId: cmd.commandId, ...m }), { qos: 0 });
    const pause = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
    say({ stage: 'starting', result: 'ok' });
    try {
      const res = await fetch(cmd.url);
      if (!res.ok || !res.body) { say({ stage: 'failed', result: `download failed ${res.status}` }); return; }
      const size = Number(res.headers.get('content-length')) || 1;
      const hash = createHash('sha256');
      let got = 0;
      let told = -1;
      for await (const part of res.body) {
        hash.update(part);
        got += part.length;
        const p = Math.min(100, Math.floor((got / size) * 4) * 25);
        if (p !== told) { told = p; say({ stage: 'downloading', progress: p }); await pause(500); }
      }
      if (hash.digest('hex') !== cmd.sha256) { say({ stage: 'failed', result: 'file damaged' }); return; }
      say({ stage: 'installing' });
      const was = d.mode;
      await pause(1500);
      // "alert" devices stand for a unit that does not start on the new version and goes back to the old one.
      if (was !== 'alert') d.firmware = cmd.version;
    } catch (e) { say({ stage: 'failed', result: `download failed ${(e as Error).message}`.slice(0, 60) }); }
  }

  // Each device publishes on its own schedule, offset randomly so messages spread out.
  for (const d of fleet) {
    const tick = () => {
      if (d.mode !== 'offline' && client.connected) {
        step(d);
        client.publish(telemetryTopic(d.slug), payloadFor(d, args.ts!), { qos: 0 });
      }
      const asked = speeds.get(d.slug);
      const ms = asked && (!asked.until || asked.until > Date.now()) ? asked.ms : intervalMs;
      setTimeout(tick, ms * (0.9 + Math.random() * 0.2));
    };
    setTimeout(tick, Math.random() * Math.min(intervalMs, 3000));
  }

  createServer((req, res) => {
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.method === 'GET' && req.url === '/state') return send(200, fleet.map((d) => ({ slug: d.slug, type: d.type.key, mode: d.mode, outputOn: d.outputOn })));
    if (req.method === 'POST' && req.url === '/unregistered') {
      client.publish('devices/unknown-test-device-99/telemetry', JSON.stringify({ device: 'UNKNOWN-TEST-DEVICE-99', values: { level: 50 } }));
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && req.url === '/scenario') {
      let raw = '';
      req.on('data', (c) => { raw += c; if (raw.length > 2000) req.destroy(); });
      req.on('end', () => {
        try {
          const { slug, mode } = JSON.parse(raw) as { slug: string; mode: Mode };
          const d = bySlug.get(slug);
          if (!d || !['normal', 'offline', 'bad', 'alert', 'ignore-commands'].includes(mode)) return send(400, { error: 'unknown slug or mode' });
          if (d.mode === 'alert' && mode === 'normal') Object.assign(d.values, SAMPLE_RAW[fleet.indexOf(d)]!.values);
          d.mode = mode;
          console.log(`[simulator] ${slug} → ${mode}`);
          return send(200, { ok: true });
        } catch { return send(400, { error: 'bad json' }); }
      });
      return;
    }
    send(404, { error: 'not found' });
  }).listen(Number(args.control), '127.0.0.1');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
