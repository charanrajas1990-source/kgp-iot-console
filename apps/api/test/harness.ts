import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import mqtt, { type MqttClient } from 'mqtt';
import { startLocalInfra } from '@kgp/local-infra';
import { loadConfig } from '../src/config.ts';
import { hashPassword } from '../src/domain/password.ts';
import { IngestHealth, deviceCache, ingestTelemetry, type IngestDeps } from '../src/domain/ingest.ts';
import { buildApp, type App } from '../src/http/app.ts';
import { LiveHub } from '../src/live/push.ts';
import { startLocalBridge } from '../src/mqtt/bridge.ts';
import { ClientDevices, clientSubscriptions, TranslatingPublisher } from '../src/mqtt/client-devices.ts';
import { MqttCommandPublisher } from '../src/mqtt/publisher.ts';
import { createNotifier, type Notifier } from '../src/notify/notifier.ts';
import { updateOutcome, evaluateReading, ruleCache, type AlertDeps } from '../src/domain/alerts.ts';
import type { CommandDeps } from '../src/domain/commands.ts';
import { deviceStatus, type UpdateDeps } from '../src/domain/updates.ts';
import { createStores, type Stores } from '../src/store/index.ts';
import { ensureTables } from '../src/store/tables.ts';
import type { Role } from '@kgp/shared';

export const freePort = () => new Promise<number>((ok) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); });
});

export interface Harness {
  app: App;
  stores: Stores;
  hub: LiveHub;
  health: IngestHealth;
  clock: { now: Date };
  mqttUrl: string;
  apiUrl: string;
  publisher: MqttClient;
  notifier: Notifier;
  commandDeps: CommandDeps;
  updateDeps: UpdateDeps;
  alertDeps: AlertDeps;
  stop(): Promise<void>;
}

export async function startHarness(opts: { bridge?: boolean; env?: Record<string, string> } = {}): Promise<Harness> {
  const [mqttPort, ddbPort, apiPort] = [await freePort(), await freePort(), await freePort()];
  const infra = await startLocalInfra({ mqttPort, ddbPort, memory: true });
  const config = loadConfig({
    APP_ENV: 'test', ...(process.env.TEST_DATABASE_URL ? { DATABASE_URL: process.env.TEST_DATABASE_URL, DATABASE_POOL: '5' } : { DDB_ENDPOINT: `http://127.0.0.1:${ddbPort}` }), DDB_TABLE_PREFIX: `t${randomBytes(3).toString('hex')}-`,
    MQTT_URL: `mqtt://127.0.0.1:${mqttPort}`, WEB_ORIGIN: 'http://localhost:5173', SIMULATOR_ENABLED: 'true',
    // Approvals have their own tests; here an Admin's action happens at once unless a test turns them on.
    APPROVALS: 'off',
    ...(opts.env ?? {}),
  });
  const stores = createStores(config);
  await ensureTables(stores.db);
  const hub = new LiveHub(100);
  const health = new IngestHealth();
  const clock = { now: new Date() };
  const clockFn = () => clock.now;
  deviceCache.clear();
  ruleCache.clear();
  const mqttPublisher = await MqttCommandPublisher.connect(config.mqttUrl);
  const clientDevices = new ClientDevices();
  const commandPublisher = new TranslatingPublisher(mqttPublisher, clientDevices);
  const notifier = createNotifier(config, stores, clockFn);
  const app = await buildApp({ config, stores, hub, clock: clockFn, health, publisher: commandPublisher, notifier });
  await app.listen({ port: apiPort, host: '127.0.0.1' });
  const commandDeps: CommandDeps = { stores, clock: clockFn, publisher: commandPublisher, live: hub, config };
  const alertDeps: AlertDeps = { stores, clock: clockFn, live: hub, email: notifier.email, config };
  const updateDeps: UpdateDeps = { ...commandDeps, config, onUpdateOutcome: (d, version, ok) => updateOutcome(alertDeps, d, version, ok) };
  const ingestDeps: IngestDeps = {
    stores, live: hub, clock: clockFn, health,
    onReading: (device, values, receivedAt) => evaluateReading(alertDeps, device, values, receivedAt),
  };
  const bridge = opts.bridge === false ? undefined : await startLocalBridge(config.mqttUrl, config.telemetryTopicFilter, ingestDeps, () => {}, [
    { filter: config.commands.statusFilter, handle: (topic, payload) => deviceStatus(updateDeps, topic, payload) },
    ...clientSubscriptions(clientDevices, (m) => ingestTelemetry(ingestDeps, { ...m, receivedAt: new Date() }), (m) => deviceStatus(updateDeps, m.topic, m.payload)),
  ]);
  const publisher = await mqtt.connectAsync(config.mqttUrl, { clientId: `test-pub-${randomBytes(3).toString('hex')}` });
  return {
    app, stores, hub, health, clock, mqttUrl: config.mqttUrl, apiUrl: `http://127.0.0.1:${apiPort}`, publisher, notifier, commandDeps, updateDeps, alertDeps,
    async stop() {
      await publisher.endAsync();
      await mqttPublisher.close();
      await bridge?.endAsync();
      hub.stop();
      await app.close();
      await stores.db.sql?.end();
      await infra.stop();
    },
  };
}

export async function seedBasic(stores: Stores) {
  const at = new Date().toISOString();
  await stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: at });
  await stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: at });
  const base = { expectedIntervalSec: 15, commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false }, simulated: true, createdAt: at };
  await stores.devices.create({ ...base, id: 'dev_motor', slug: 'borewell-motor-01', name: 'BOREWELL-MOTOR-01', typeKey: 'motor', siteId: 'site_a', network: 'LTE' });
  await stores.devices.create({ ...base, id: 'dev_tank', slug: 'ohss-overhead-tank', name: 'OHSS-OVERHEAD-TANK', typeKey: 'tank', siteId: 'site_a', network: 'WiFi' });
  await stores.devices.create({ ...base, id: 'dev_bin', slug: 'market-smart-dustbin-04', name: 'MARKET-SMART-DUSTBIN-04', typeKey: 'dustbin', siteId: 'site_b', network: 'LTE' });
}

export async function createUser(stores: Stores, role: Role, siteIds: string[] | '*', opts: { mustChange?: boolean; vendor?: string; deviceIds?: string[] } = {}) {
  const password = `pw-${randomBytes(8).toString('hex')}`;
  const id = `usr_${randomBytes(4).toString('hex')}`;
  const email = `${id}@example.test`;
  await stores.users.create({ id, email, name: `${role} ${id}`, role, siteIds, passwordHash: await hashPassword(password), mustChangePassword: opts.mustChange ?? false, createdAt: new Date().toISOString(), ...(opts.vendor ? { vendor: opts.vendor } : {}), ...(opts.deviceIds ? { deviceIds: opts.deviceIds } : {}) });
  return { id, email, password };
}

/** Minimal browser-like client: keeps the session cookie and sends the CSRF token. */
export class Client {
  cookie = '';
  csrf = '';
  constructor(private base: string) {}
  async req(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf && method !== 'GET' ? { 'x-csrf-token': this.csrf } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const set = res.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await res.text();
    let json: any = undefined;
    try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, json, text, headers: res.headers };
  }
  async login(email: string, password: string) {
    const r = await this.req('POST', '/api/auth/login', { email, password });
    if (r.status === 200) this.csrf = r.json.csrfToken;
    return r;
  }
}

export async function waitFor<T>(fn: () => Promise<T | undefined | null | false>, ms = 5000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * A signed-in client without going through /login, so tests that need many users do not trip the
 * per-address sign-in rate limit (which has its own tests).
 */
export async function signedIn(h: Pick<Harness, 'stores' | 'apiUrl'>, role: Role, siteIds: string[] | '*', opts: { vendor?: string; deviceIds?: string[]; /** When the test's clock was moved. */ at?: Date } = {}) {
  const { sha256 } = await import('../src/domain/auth.ts');
  const u = await createUser(h.stores, role, siteIds, opts);
  const raw = randomBytes(32).toString('base64url');
  const csrf = randomBytes(16).toString('base64url');
  const now = opts.at ?? new Date();
  await h.stores.ephemeral.putSession({
    tokenHash: sha256(raw), userId: u.id, csrfToken: csrf, createdAt: now.toISOString(), lastUsedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 12 * 3600_000).toISOString(),
  });
  const c = new Client(h.apiUrl);
  c.cookie = `kgp_session=${raw}`;
  c.csrf = csrf;
  return { client: c, user: u };
}
