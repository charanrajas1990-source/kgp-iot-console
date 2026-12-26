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
import { createServer } from 'node:http';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import mqtt from 'mqtt';
import { getType, telemetryTopic, type DeviceTypeDef } from '@kgp/shared';
import { SAMPLE_DEVICES, SAMPLE_RAW, simulatedEnergy } from '@kgp/shared/sample-fleet';

export type Mode = 'normal' | 'offline' | 'bad' | 'alert' | 'ignore-commands';

const COUNTERS = new Set(['energy', 'runHours', 'odometer', 'totalFlow', 'totalVolume', 'generated', 'sessionEnergy', 'waterUsedToday', 'totalRainfall', 'entries', 'exits', 'revenue', 'motionEvents']);

interface SimDevice {
  slug: string;
  name: string;
  type: DeviceTypeDef;
  values: Record<string, number | string>;
  outputOn: boolean;
  mode: Mode;
  badStep: number;
}

export function createFleet(): SimDevice[] {
  return SAMPLE_RAW.map((raw, i) => ({
    slug: SAMPLE_DEVICES[i]!.slug, name: raw.name, type: getType(raw.type)!, values: { ...raw.values },
    outputOn: raw.outputOn, mode: raw.startsOffline ? 'offline' : 'normal', badStep: 0,
  }));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Moves each reading a little, keeps counters rising, and respects whether the output is on. */
export function step(d: SimDevice, rand = Math.random): void {
  const v = d.values;
  for (const m of d.type.metrics) {
    const cur = v[m.key];
    if (m.kind !== 'number' || typeof cur !== 'number') continue;
    // Meters follow a fixed curve over time (shared with the history backfill), so they never go back.
    const metered = simulatedEnergy(d.slug, m.key, Date.now());
    if (metered !== undefined) { v[m.key] = metered; continue; }
    if (COUNTERS.has(m.key)) {
      if (d.outputOn || !d.type.controllable) v[m.key] = round(cur + rand() * Math.max(0.01, Math.abs(cur) * 0.0005), Math.max(m.decimals, 2));
      continue;
    }
    const [lo, hi] = m.scale ?? [Math.min(0, cur * 0.5), Math.max(1, cur * 1.5)];
    const span = hi - lo || 1;
    v[m.key] = round(clamp(cur + (rand() * 2 - 1) * span * 0.02, lo, hi), m.decimals);
  }
  switch (d.type.key) {
    case 'traffic': v.phase = ['Red', 'Yellow', 'Green'][Math.floor(rand() * 3)]!; break;
    case 'parking': {
      const total = Number(v.total) || 120;
      const occ = clamp(Math.round(Number(v.occupied) + (rand() * 6 - 3)), 0, total);
      v.occupied = occ; v.available = total - occ; v.occupancy = round((occ / total) * 100, 1); break;
    }
    case 'gas_leak': v.status = Number(v.gasLevel) > 400 ? 'Leak Detected' : 'Safe'; break;
    case 'smoke_detector': v.status = Number(v.smokeLevel) > 40 ? 'Smoke Detected' : 'Clear'; break;
    case 'fire_alarm_gateway': v.status = Number(v.activeAlarms) > 0 ? 'Alarm' : 'Normal'; v.activeAlarms = 0; break;
    case 'rain_wind': if (rand() < 0.1) v.windDirection = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.floor(rand() * 8)]!; break;
    case 'irrigation_valve': v.valveStatus = d.outputOn ? 'Open' : 'Closed'; if (!d.outputOn) v.flowRate = 0; break;
    case 'gps_tracker': if (!d.outputOn) { v.speed = 0; v.ignition = 'OFF'; } else v.ignition = 'ON'; break;
    case 'generator_monitor': v.status = d.outputOn && Number(v.load) > 0 ? 'Running' : 'Standby'; break;
    case 'tank': v.volume = Math.round(Number(v.level) * 50); break;
  }
  if (d.type.controllable && !d.outputOn && ['street_light', 'smart_meter', 'motor', 'ev_charger', 'water_flow_meter', 'irrigation_controller'].includes(d.type.key)) {
    if ('load' in v) v.load = 0;
    if ('current' in v) v.current = 0;
    if ('rpm' in v) v.rpm = 0;
    if ('power' in v) v.power = 0;
    if ('flowRate' in v) v.flowRate = 0;
  }
}

/** Pushes the type's watched reading beyond its limit. */
export function applyAlert(d: SimDevice): void {
  const lim = d.type.limit;
  if (!lim) return;
  if (lim.high !== undefined) d.values[lim.metric] = round(lim.high * 1.25 + 1, 1);
  else if (lim.low !== undefined) d.values[lim.metric] = round(lim.low * 0.5, 1);
}

/** A sequence of broken messages, for testing validation and the rejected-messages log. */
export function badPayload(d: SimDevice): string {
  const variants = [
    'not json at all',
    JSON.stringify({ device: d.name }),
    JSON.stringify({ device: d.name, values: { [d.type.primary]: 'not-a-number' } }),
    JSON.stringify({ device: d.name, values: { surpriseField: 42, [d.type.primary]: d.values[d.type.primary] } }),
    JSON.stringify([1, 2, 3]),
  ];
  return variants[d.badStep++ % variants.length]!;
}

export function payloadFor(d: SimDevice, withTs: boolean): string {
  if (d.mode === 'bad') return badPayload(d);
  if (d.mode === 'alert') applyAlert(d);
  return JSON.stringify({ device: d.name, values: d.values, ...(withTs ? { ts: Math.floor(Date.now() / 1000) } : {}) });
}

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
      const cmd = JSON.parse(body) as { commandId?: string; action?: string; expiresAt?: string };
      if (!cmd.commandId) return;
      const expired = cmd.expiresAt ? Date.parse(cmd.expiresAt) < Date.now() : true;
      if (!expired) {
        if (cmd.action === 'on') d.outputOn = true;
        if (cmd.action === 'off') d.outputOn = false;
      }
      client.publish(`devices/${d.slug}/status`, JSON.stringify({ commandId: cmd.commandId, result: expired ? 'expired' : 'ok', output: d.outputOn ? 'on' : 'off' }), { qos: 0 });
    } catch { /* ignore malformed commands, like real firmware would */ }
  });

  // Each device publishes on its own schedule, offset randomly so messages spread out.
  for (const d of fleet) {
    const tick = () => {
      if (d.mode !== 'offline' && client.connected) {
        step(d);
        client.publish(telemetryTopic(d.slug), payloadFor(d, args.ts!), { qos: 0 });
      }
      setTimeout(tick, intervalMs * (0.9 + Math.random() * 0.2));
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
