/**
 * Load test (client scope 13 and 15): about 1,000 simulated devices reporting, with screens open and
 * commands sent at the same time, on a real PostgreSQL. Runs entirely on this computer; it starts its own
 * broker, database and API and removes them afterwards.
 *   pnpm --filter @kgp/api load-test [--devices 1000] [--interval 30] [--minutes 3] [--people 20] [--db-delay 2]
 * --db-delay adds milliseconds each way between the API and the database, as on a network.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, connect } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startLocalInfra } from '@kgp/local-infra';
import { startPostgres } from '@kgp/local-infra/postgres';
import { SAMPLE_RAW, SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { getType } from '@kgp/shared';
import mqtt from 'mqtt';
import { loadConfig } from '../config.ts';
import { sha256 } from '../domain/auth.ts';
import { hashPassword } from '../domain/password.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';

const { values: a } = parseArgs({ args: process.argv.slice(2).filter((x) => x !== '--'), options: {
  devices: { type: 'string', default: '1000' }, interval: { type: 'string', default: '30' }, minutes: { type: 'string', default: '3' },
  people: { type: 'string', default: '20' }, 'db-delay': { type: 'string', default: '2' },
} });
const N = Number(a.devices); const INTERVAL = Number(a.interval) * 1000; const RUN = Number(a.minutes) * 60_000; const PEOPLE = Number(a.people); const DELAY = Number(a['db-delay']);

const freePort = () => new Promise<number>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
const [mqttPort, ddbPort, apiPort, pgPort, proxyPort] = [await freePort(), await freePort(), await freePort(), await freePort(), await freePort()];
const infra = await startLocalInfra({ mqttPort, ddbPort, memory: true });
const pg = await startPostgres({ port: pgPort });
const proxy = createServer((c) => {
  const s = connect(pgPort, '127.0.0.1');
  c.setNoDelay(); s.setNoDelay();
  c.on('data', (d) => setTimeout(() => s.write(d), DELAY)); s.on('data', (d) => setTimeout(() => c.write(d), DELAY));
  c.on('close', () => s.destroy()); s.on('close', () => c.destroy()); c.on('error', () => s.destroy()); s.on('error', () => c.destroy());
}).listen(proxyPort, '127.0.0.1');
const prefix = 'load-';
const config = loadConfig({ APP_ENV: 'local', DATABASE_URL: pg.url, DDB_TABLE_PREFIX: prefix, SIMULATOR_ENABLED: 'true' });
const stores = createStores(config);
await ensureTables(stores.db);
const sql = stores.db.sql!;

// ---------- 1,000 devices of every type, over the sample sites; a third accept JSON commands and answer (never sent to vehicles: the console refuses while one moves)
const at = new Date().toISOString();
for (const s of SAMPLE_SITES) await stores.sites.put({ ...s, createdAt: at });
const fleet = Array.from({ length: N }, (_, i) => ({ raw: SAMPLE_RAW[i % SAMPLE_RAW.length]!, id: `dev_load_${i}`, slug: `load-${i}`, site: SAMPLE_SITES[i % SAMPLE_SITES.length]!, json: i % 3 === 0, sentAt: 0 }));
for (let i = 0; i < N; i += 50) await Promise.all(fleet.slice(i, i + 50).map((d) => stores.devices.create({
  id: d.id, slug: d.slug, name: `LOAD-${d.slug}`, typeKey: d.raw.type, siteId: d.site.id, network: d.raw.network, expectedIntervalSec: INTERVAL / 1000,
  commandMode: d.json ? 'json' : 'legacy', capabilities: { reboot: d.json, ota: false }, simulated: true, createdAt: at,
})));
const password = randomBytes(12).toString('hex');
const hash = await hashPassword(password);
const people = await Promise.all(Array.from({ length: PEOPLE }, async (_, i) => {
  const id = `usr_load_${i}`;
  await stores.users.create({ id, email: `${id}@example.test`, name: `Load ${i}`, role: 'Admin', siteIds: '*', passwordHash: hash, mustChangePassword: false, createdAt: at });
  const raw = randomBytes(32).toString('base64url');
  const csrf = randomBytes(16).toString('base64url');
  await stores.ephemeral.putSession({ tokenHash: sha256(raw), userId: id, csrfToken: csrf, createdAt: at, lastUsedAt: at, expiresAt: new Date(Date.now() + 3600_000).toISOString() });
  return { headers: { cookie: `kgp_session=${raw}`, 'x-csrf-token': csrf } };
}));

// ---------- the API, as its own process
const api = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: new URL('../..', import.meta.url), stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, APP_ENV: 'local', PORT: String(apiPort), DATABASE_URL: `postgresql://postgres:postgres@127.0.0.1:${proxyPort}/kgp`, DDB_TABLE_PREFIX: prefix, MQTT_URL: `mqtt://127.0.0.1:${mqttPort}`, SIMULATOR_ENABLED: 'true', EMAIL_TRANSPORT: 'off' },
});
const errors: string[] = [];
const onLog = (d: Buffer) => { for (const l of d.toString().split('\n')) if (/"level":[4-6]0|failed|Error/.test(l) && errors.length < 200) errors.push(l.slice(0, 300)); };
api.stdout.on('data', onLog); api.stderr.on('data', onLog);
const base = `http://127.0.0.1:${apiPort}`;
for (let i = 0; ; i++) { if (await fetch(`${base}/api/auth/key`).then((r) => r.ok, () => false)) break; if (i > 100) throw new Error(`API did not start\n${errors.join('\n')}`); await sleep(200); }

// ---------- the devices' side
const bus = await mqtt.connectAsync(`mqtt://127.0.0.1:${mqttPort}`);
await bus.subscribeAsync(['devices/+/command']);
bus.on('message', (topic, body) => {
  const cmd = JSON.parse(body.toString()) as { commandId?: string; action?: string };
  if (cmd.commandId) bus.publish(`devices/${topic.split('/')[1]}/status`, JSON.stringify({ commandId: cmd.commandId, result: 'ok', output: cmd.action === 'off' ? 'off' : 'on' }));
});
let sent = 0; let seq = 0;
const report = (d: (typeof fleet)[number]) => {
  const values = Object.fromEntries(Object.entries(d.raw.values).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * (0.97 + Math.random() * 0.06) * 100) / 100 : v]));
  d.sentAt = performance.now();
  sent++;
  bus.publish(`devices/${d.slug}/telemetry`, JSON.stringify({ device: d.slug, values, msgId: `m${seq++}` }), { qos: 0 });
};

// ---------- the people's side: a live connection each, and the main screens opened again and again
const pct = (list: number[], p: number) => { const s = [...list].sort((x, y) => x - y); return s.length ? Math.round(s[Math.min(s.length - 1, Math.floor(s.length * p))]!) : NaN; };
const live: number[] = []; const times: Record<string, number[]> = {}; const commands: number[] = []; let httpFailed = 0; let commandFailed = 0;
const byId = new Map(fleet.map((d) => [d.id, d]));
const get = async (p: (typeof people)[number], name: string, path: string) => {
  const t = performance.now();
  const r = await fetch(base + path, { headers: p.headers }).catch(() => null);
  const text = await r?.text();
  if (!r?.ok) { httpFailed++; if (errors.length < 200) errors.push(`${path}: ${r?.status} ${text?.slice(0, 120)}`); }
  (times[name] ??= []).push(performance.now() - t);
};
const sockets = await Promise.all(people.map(async (p) => {
  const t = await (await fetch(`${base}/api/ws-ticket`, { method: 'POST', headers: p.headers })).json() as { ticket: string };
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/ws?ticket=${t.ticket}`);
  ws.onmessage = (m) => {
    const e = JSON.parse(String(m.data)) as { type: string; items: { deviceId: string }[] };
    if (e.type === 'readings') for (const it of e.items) { const s = byId.get(it.deviceId)?.sentAt; if (s) live.push(performance.now() - s); }
  };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  return ws;
}));

const stored = async () => Number((await sql.query(`SELECT count(*)::int AS n FROM "${stores.db.t.telemetry}" WHERE pk LIKE 'dev\\_load\\_%' AND data ? 'values'`)).rows[0]!.n);
let on = true;
const devicesLoop = fleet.map(async (d, i) => { await sleep((i / N) * INTERVAL); while (on) { report(d); await sleep(INTERVAL); } });
const peopleLoop = people.map(async (p, i) => {
  await sleep(i * 300);
  while (on) {
    const d = fleet[Math.floor(Math.random() * N)]!;
    await get(p, 'Fleet overview', '/api/fleet');
    await sleep(1500);
    await get(p, 'Device page', `/api/devices/${d.id}`);
    await get(p, 'Alerts', '/api/alerts');
    await sleep(1500);
    await get(p, 'Notices', '/api/notices');
    await sleep(1500);
  }
});
const json = fleet.filter((d) => d.json && getType(d.raw.type)?.controllable && d.raw.type !== 'gps_tracker');
const commandLoop = (async () => {
  await sleep(INTERVAL + 2000); // every device has reported once
  for (let n = 0; on; n++) {
    const p = people[n % PEOPLE]!; const d = json[(n * 7) % json.length]!;
    const t = performance.now();
    const r = await fetch(`${base}/api/devices/${d.id}/commands`, { method: 'POST', headers: { ...p.headers, 'content-type': 'application/json' }, body: JSON.stringify({ action: n % 2 ? 'on' : 'off', password, reason: 'Load test', acceptWarning: true }) });
    const body = await r.json() as { command?: { id: string; status: string } };
    let status = body.command?.status ?? `HTTP ${r.status} ${JSON.stringify(body).slice(0, 150)}`;
    while (body.command && ['sending', 'waiting'].includes(status) && performance.now() - t < 30_000) {
      await sleep(100);
      status = (await stores.commands.get(body.command.id))?.status ?? status;
    }
    if (status === 'confirmed') commands.push(performance.now() - t); else { commandFailed++; if (errors.length < 200) errors.push(`command: ${status}`); }
    await sleep(1000);
  }
})();

console.log(`${N} devices, one message each ${INTERVAL / 1000} s (${(N / (INTERVAL / 1000)).toFixed(1)} a second), ${PEOPLE} people, database ${DELAY} ms away each way, ${RUN / 60_000} min`);
await sleep(RUN);
on = false;
await Promise.all([commandLoop, ...peopleLoop]);
await sleep(3000);
const steady = { sent, stored: await stored(), live: [...live] };

// ---------- everyone at the same moment
await Promise.all(devicesLoop);
await sleep(3000);
const before = await stored(); const sentBefore = sent; live.length = 0;
const t0 = performance.now();
fleet.forEach(report);
let burst = NaN;
while (performance.now() - t0 < 60_000) { if (await stored() - before >= sent - sentBefore) { burst = performance.now() - t0; break; } await sleep(50); }
await sleep(2000);
const total = await stored();

const out = {
  messages: { sent: steady.sent, stored: steady.stored }, liveMs: { p50: pct(steady.live, 0.5), p95: pct(steady.live, 0.95), max: pct(steady.live, 1) },
  screensMs: Object.fromEntries(Object.entries(times).map(([k, v]) => [k, { n: v.length, p50: pct(v, 0.5), p95: pct(v, 0.95), max: pct(v, 1) }])), requestsFailed: httpFailed,
  commands: { confirmed: commands.length, failed: commandFailed, p50: pct(commands, 0.5), p95: pct(commands, 0.95), max: pct(commands, 1) },
  allAtOnce: { sent: sent - sentBefore, stored: total - before, allStoredMs: Math.round(burst), liveP95: pct(live, 0.95), liveMax: pct(live, 1) },
};
console.log(JSON.stringify(out, null, 1));
if (errors.length) console.log(`API or request errors (${errors.length}):\n${[...new Set(errors)].slice(0, 12).join('\n')}`);
const ok = out.messages.sent === out.messages.stored && out.allAtOnce.sent === out.allAtOnce.stored && out.liveMs.p95 < 5000 && httpFailed === 0
  && commandFailed === 0 && commands.length > 0 && Object.values(out.screensMs).every((s) => s.p95 < 3000);
console.log(ok ? 'PASSED: the scope\'s design targets' : 'NOT PASSED');
sockets.forEach((s) => s.close());
await bus.endAsync(); api.kill(); await sql.end(); proxy.close(); await pg.stop(); await infra.stop();
process.exitCode = ok ? 0 : 1;
