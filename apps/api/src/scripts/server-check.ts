/**
 * Rehearsal of the one server (client scope 14) on this computer: builds the release that goes to AWS and runs its
 * two programs as they run there, on a real PostgreSQL, with devices that sign in one by one over an encrypted
 * connection. Leaves nothing behind.
 *   pnpm --filter @kgp/api server-check [--devices 1000] [--interval 30] [--minutes 2]
 * Not covered here: Docker, Caddy (HTTPS) and AWS itself.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { startPostgres } from '@kgp/local-infra/postgres';
import { newNonce, NONCE_HEADER, sealBody, sealContext, TIME_HEADER, type SealKey } from '@kgp/shared';
import mqtt, { type MqttClient } from 'mqtt';
import { secretHash } from '../broker/broker.ts';
import { sha256 } from '../domain/auth.ts';
import { hashPassword } from '../domain/password.ts';
import { createStores } from '../store/index.ts';
import { LIVE_TABLE_PREFIX } from '../store/db.ts';
import { deviceSecrets } from '../store/device-secrets.ts';
import { ensureTables } from '../store/tables.ts';

const { values: a } = parseArgs({ args: process.argv.slice(2).filter((x) => x !== '--'), options: { devices: { type: 'string', default: '1000' }, interval: { type: 'string', default: '30' }, minutes: { type: 'string', default: '2' } } });
const N = Number(a.devices); const INTERVAL = Number(a.interval) * 1000;
const freePort = () => new Promise<number>((ok) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
let failed = 0;
const check = (what: string, ok: boolean, more = '') => { if (!ok) failed++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${more ? `: ${more}` : ''}`); };
const until = async (fn: () => Promise<boolean> | boolean, ms: number) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; };

const { buildServer } = await import(new URL('../../../../infra/server/build.mjs', import.meta.url).href) as { buildServer(): Promise<{ dir: string; version: string }> };
const release = await buildServer();
const dir = mkdtempSync(join(tmpdir(), 'kgp-server-'));
const HOST = 'mqtt.example.test';
execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', `/CN=${HOST}`, '-addext', `subjectAltName=DNS:${HOST}`, '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem')], { stdio: 'ignore' });
const ca = readFileSync(join(dir, 'cert.pem'), 'utf8');
const [pgPort, apiPort, tlsPort, plainPort] = [await freePort(), await freePort(), await freePort(), await freePort()];
const pg = await startPostgres({ port: pgPort });
const stores = createStores({ ddbEndpoint: undefined, region: 'ap-south-1', tablePrefix: LIVE_TABLE_PREFIX, rawRetentionDays: 90, postgres: { url: pg.url, caFile: undefined, max: 20 } });
await ensureTables(stores.db);

// ---------- one Admin, one site, N devices with a password each
const at = new Date().toISOString();
await stores.sites.put({ id: 's', name: 'Test site', order: 1, createdAt: at });
const fleet = Array.from({ length: N }, (_, i) => ({ id: `d${i}`, slug: `test-${i}`, password: randomBytes(24).toString('base64url') }));
for (let i = 0; i < N; i += 50) await Promise.all(fleet.slice(i, i + 50).map(async (d) => {
  await stores.devices.create({ id: d.id, slug: d.slug, name: d.slug, typeKey: 'street_light', siteId: 's', network: 'LTE', expectedIntervalSec: INTERVAL / 1000, commandMode: 'json', capabilities: { reboot: true, ota: true }, simulated: false, createdAt: at });
  await deviceSecrets(stores.db).put(d.id, { hash: secretHash(d.password), madeAt: at, madeByName: 'check' });
}));
const adminPassword = randomBytes(12).toString('hex'); const session = randomBytes(32).toString('base64url'); const csrf = randomBytes(16).toString('base64url');
await stores.users.create({ id: 'u', email: 'admin@example.test', name: 'Check', role: 'Admin', siteIds: '*', passwordHash: await hashPassword(adminPassword), mustChangePassword: false, createdAt: at });
await stores.ephemeral.putSession({ tokenHash: sha256(session), userId: 'u', csrfToken: csrf, createdAt: at, lastUsedAt: at, expiresAt: new Date(Date.now() + 3600_000).toISOString() });

// ---------- the two programs, with the settings of the real server
const verify = randomBytes(32).toString('hex');
const WEB = 'https://app.example.test';
const env = {
  PATH: process.env.PATH, APP_ENV: 'production', HOSTING: 'server', PORT: String(apiPort), DATABASE_URL: pg.url, DATABASE_POOL: '10', DDB_TABLE_PREFIX: LIVE_TABLE_PREFIX, WEB_ORIGIN: WEB, API_ORIGIN: 'https://api.example.test',
  PUBLIC_WS_URL: 'wss://api.example.test/api/ws', ORIGIN_VERIFY: verify, MQTT_URL: `mqtt://127.0.0.1:${plainPort}`, STARTER_MQTT_HOST: HOST, BROKER_SERVER_PASSWORD: randomBytes(32).toString('hex'),
  BROKER_CERT_FILE: join(dir, 'cert.pem'), BROKER_KEY_FILE: join(dir, 'key.pem'), BROKER_TLS_PORT: String(tlsPort), BROKER_PLAIN_PORT: String(plainPort),
};
const logs: string[] = [];
const run = (name: string) => {
  const p = spawn(process.execPath, [join(release.dir, `${name}.mjs`)], { env: env as unknown as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d: Buffer) => { for (const l of d.toString().split('\n')) if (l && (!l.includes('"level":30') || logs.length < 5)) logs.push(`${name}: ${l.slice(0, 300)}`); });
  return p;
};
const usage = (p: ChildProcess) => { const [rss, cpu] = execFileSync('ps', ['-o', 'rss=,time=', '-p', String(p.pid)], { encoding: 'utf8' }).trim().split(/\s+/); return { mb: Math.round(Number(rss) / 1024), cpu: cpu!.split(':').reduce((s, x) => s * 60 + Number(x), 0) }; };
const base = `http://127.0.0.1:${apiPort}`;
const health = async () => { const r = await fetch(`${base}/api/health`).catch(() => null); return { ...(await r?.json().catch(() => ({})) as { ok?: boolean; broker?: boolean; receiver?: boolean }), status: r?.status }; };
const site = (extra: Record<string, string> = {}) => ({ 'x-kgp-origin-verify': verify, 'x-kgp-client': '203.0.113.9', cookie: `__Host-kgp_session=${session}`, ...extra });
const post = async (path: string, payload: unknown, extra: Record<string, string> = {}) => {
  const key = await (await fetch(`${base}/api/auth/key`, { headers: site() })).json() as SealKey;
  const nonce = newNonce();
  const body = await sealBody(key, sealContext('POST', path, nonce, key.time), payload);
  const r = await fetch(base + path, { method: 'POST', headers: site({ 'content-type': 'application/json', origin: WEB, 'x-csrf-token': csrf, [NONCE_HEADER]: nonce, [TIME_HEADER]: key.time, ...extra }), body: JSON.stringify(body) });
  return { status: r.status, json: await r.json() as Record<string, any> };
};

let api = run('server'); // first on purpose: it must wait for the broker
await sleep(1500);
let broker = run('broker');
const clients: MqttClient[] = [];
try {
  check('starts, and reports every part healthy', await until(async () => (await health()).ok === true, 40_000), JSON.stringify(await health()));

  // ---------- who may come in
  const direct = async (path: string, h: Record<string, string> = {}) => (await fetch(base + path, { headers: h })).status;
  check('refuses calls that do not come through the website', await direct('/api/fleet', { cookie: `__Host-kgp_session=${session}` }) === 403 && await direct('/api/auth/key') === 403);
  check('answers the website', await direct('/api/fleet', site()) === 200);
  check('a wrong update address gives nothing away', await direct(`/api/fw/x/y/${'z'.repeat(43)}`) === 404);
  const ticket = await post('/api/ws-ticket', {});
  check('sends open screens to its own live-update address', ticket.json.url === env.PUBLIC_WS_URL && Boolean(ticket.json.ticket));
  const seen = new Set<string>(); const lag: number[] = []; const sentAt = new Map<string, number>();
  const ws = new WebSocket(`ws://127.0.0.1:${apiPort}/api/ws?ticket=${ticket.json.ticket}`);
  ws.onmessage = (m) => { const e = JSON.parse(String(m.data)); if (e.type === 'readings') for (const it of e.items) { seen.add(it.deviceId); const s = sentAt.get(it.deviceId); if (s) lag.push(performance.now() - s); } };
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  const starter = await (await fetch(`${base}/api/devices/d0/starter-code`, { headers: site() })).text();
  check('starter code has the broker address and the root certificate, not a password', starter.includes(`MQTT_HOST = "${HOST}"`) && starter.includes('BEGIN CERTIFICATE') && starter.includes('DEVICE_PASSWORD = ""'));

  // ---------- N devices
  const t0 = performance.now();
  for (let i = 0; i < N; i += 50) await Promise.all(fleet.slice(i, i + 50).map(async (d, k) => {
    const c = await mqtt.connectAsync(`mqtts://127.0.0.1:${tlsPort}`, { clientId: d.slug, username: d.slug, password: d.password, ca, servername: HOST, reconnectPeriod: 3000, connectTimeout: 20_000 });
    c.on('message', (_t, buf) => { const cmd = JSON.parse(buf.toString()) as { commandId: string }; c.publish(`devices/${d.slug}/status`, JSON.stringify({ commandId: cmd.commandId, result: 'ok' })); });
    c.on('error', () => undefined);
    await c.subscribeAsync(`devices/${d.slug}/command`, { qos: 1 });
    clients[i + k] = c;
  }));
  check(`${N} devices signed in, each with its own password, encrypted`, clients.length === N, `${((performance.now() - t0) / 1000).toFixed(1)} s`);

  let sent = 0; let on = true; const before = [usage(api), usage(broker)]; const start = performance.now();
  const loops = fleet.map(async (d, i) => {
    await sleep((i / N) * INTERVAL);
    while (on) {
      sentAt.set(d.id, performance.now());
      clients[i]!.publish(`devices/${d.slug}/telemetry`, JSON.stringify({ values: { voltage: 230 + Math.random(), current: 0.4, load: 88, energy: 12, pf: 0.96, temp: 40 }, msgId: `m${sent++}`, info: { fw: '1.0.0', rssi: -71 } }));
      await sleep(INTERVAL);
    }
  });
  await sleep(INTERVAL + 2000);
  // ---------- commands meanwhile
  const took: number[] = []; let confirmed = 0; const commands = 20;
  for (let i = 0; i < commands; i++) {
    const t = performance.now();
    const r = await post(`/api/devices/${fleet[(i * 37) % N]!.id}/commands`, { action: 'on', password: adminPassword, reason: 'Rehearsal' });
    if (r.status !== 201) { logs.push(`command: ${r.status} ${JSON.stringify(r.json)}`); continue; }
    if (await until(async () => (await stores.commands.get(r.json.command.id))?.status === 'confirmed', 10_000)) { confirmed++; took.push(performance.now() - t); }
  }
  check('commands reach devices and come back confirmed', confirmed === commands, `${confirmed} of ${commands}, slowest ${(Math.max(...took) / 1000).toFixed(1)} s`);
  await sleep(Math.max(0, Number(a.minutes) * 60_000 - (performance.now() - start)));
  on = false;
  await sleep(4000);
  const secs = (performance.now() - start) / 1000; const after = [usage(api), usage(broker)];
  const stored = Number((await stores.db.sql!.query(`SELECT count(*)::int AS n FROM "${stores.db.t.telemetry}" WHERE data ? 'values'`)).rows[0]!.n);
  check('every reading was saved', stored === sent, `${stored} of ${sent} (${(sent / secs).toFixed(0)} a second)`);
  lag.sort((x, y) => x - y);
  check('open screens follow within a few seconds', seen.size === N && lag[Math.floor(lag.length * 0.95)]! < 3000, `95 % within ${(lag[Math.floor(lag.length * 0.95)]! / 1000).toFixed(1)} s`);
  console.log(`     memory: API ${after[0]!.mb} MB, broker ${after[1]!.mb} MB; processor: API ${((after[0]!.cpu - before[0]!.cpu) / secs * 100).toFixed(0)} %, broker ${((after[1]!.cpu - before[1]!.cpu) / secs * 100).toFixed(0)} % of one core of this computer`);
  const bytes = Number((await stores.db.sql!.query(`SELECT pg_total_relation_size('"${stores.db.t.telemetry}"') AS n`)).rows[0]!.n);
  console.log(`     database: ${Math.round(bytes / stored)} bytes for each reading`);
  void loops;

  // ---------- the nightly copy
  if (await new Promise((ok) => spawn('pg_dump', ['--version'], { stdio: 'ignore' }).on('error', () => ok(false)).on('exit', (c) => ok(c === 0)))) {
    const out = join(dir, 'db.dump');
    try { execFileSync('sh', [join(release.dir, 'dump.sh'), out], { env: { ...process.env, DATABASE_URL: pg.url }, stdio: ['ignore', 'pipe', 'pipe'] }); check('the nightly copy is made and can be read back', true); } catch (e) {
      const m = String((e as { stderr?: Buffer }).stderr ?? e);
      if (/server version mismatch/.test(m)) console.log('--   the nightly copy: not checked, this computer has an older pg_dump than the database'); else check('the nightly copy', false, m.slice(0, 200));
    }
  }

  // ---------- when something stops
  broker.kill('SIGKILL');
  check('monitoring sees a stopped broker', await until(async () => { const h = await health(); return h.status === 503 && h.broker === false && h.receiver === false; }, 15_000));
  const refused = await post('/api/devices/d1/commands', { action: 'on', password: adminPassword, reason: 'Rehearsal' });
  check('a command without a broker is shown as failed, not as sent', refused.json.command?.status === 'failed' || refused.status === 409, refused.json.command?.detail ?? refused.json.message);
  broker = run('broker');
  check('the broker comes back, and the devices by themselves', await until(async () => (await health()).ok === true && clients.filter((c) => c.connected).length === N, 60_000), `${clients.filter((c) => c.connected).length} devices`);
  const old = api; const gone = new Promise<number | null>((ok) => old.once('exit', (c) => ok(c)));
  old.kill('SIGTERM');
  check('a new version: the old API stops cleanly', await gone === 0);
  api = run('server');
  check('the new one starts, and no device lost its connection', await until(async () => (await health()).ok === true, 30_000) && clients.filter((c) => c.connected).length === N);
} finally {
  for (const c of clients) c?.end(true);
  api.kill('SIGKILL'); broker.kill('SIGKILL');
  await stores.db.sql!.end(); await pg.stop();
  rmSync(dir, { recursive: true, force: true });
}
const odd = logs.filter((l) => /"level":[56]0|Error|failed/.test(l));
if (failed || odd.length) console.log(`\nMessages:\n${odd.concat(failed ? logs.slice(-15) : []).slice(0, 30).join('\n')}`);
console.log(failed ? `\n${failed} checks failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
