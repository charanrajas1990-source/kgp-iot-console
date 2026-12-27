import type { Role } from '@kgp/shared';
/**
 * The hosted demo (APP_ENV=demo), for showing the console without the client's AWS setup.
 * SIMULATED DATA ONLY.
 *
 * Vercel runs several copies of the function at once, so all state is in the database: the demo's
 * own DynamoDB tables in AWS (kgp-console-demo-*), or the in-process emulator for tests and local runs.
 * - The sample fleet, simulated history and three demo accounts are written once (seedDemo).
 * - Simulated devices send on fixed 15-second time slots. Readings are worked out from the time alone,
 *   so every copy computes the same message, and only the copy that claims a slot sends it. Functions
 *   sleep between requests, so the simulation catches up at the start of requests.
 * - Commands reach the simulated devices; their answers and on/off state are shared rows.
 * - Live updates are rows that browsers poll (see shared.ts).
 *
 * It never connects to a real device, broker or email service, and config.ts refuses any table that is
 * not kgp-console-demo-*. Production refuses simulated devices.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AddressInfo } from 'node:net';
// dynalite ships no types.
// @ts-expect-error untyped module
import dynalite from 'dynalite';
import { SAMPLE_SITES, hash01, simulatedInfo } from '@kgp/shared/sample-fleet';
import { createFleet, slotValues, type SimDevice } from '@kgp/simulator/fleet';
import { loadConfig, type Config } from '../config.ts';
import { seedSampleFleet, seedSampleHistory } from '../dev/sample-data.ts';
import { commandOutcome, updateOutcome, evaluateReading, sweepOffline, type AlertDeps } from '../domain/alerts.ts';
import { evaluateRules, runAutomationTick, type AutomationDeps } from '../domain/automation.ts';
import { sweepCommands, type CommandDeps } from '../domain/commands.ts';
import { IngestHealth, ingestTelemetry } from '../domain/ingest.ts';
import { hashPassword, passwordProblem } from '../domain/password.ts';
import { expireApprovals } from '../domain/approvals.ts';
import { deviceStatus, downloadFirmware, runUpdates, type UpdateDeps } from '../domain/updates.ts';
import { runRetention } from '../domain/retention.ts';
import { runRollup } from '../domain/rollup.ts';
import { buildApp, type App } from '../http/app.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import { createNotifier } from '../notify/notifier.ts';
import { createStores, type Stores } from '../store/index.ts';
import { removeExpired } from '../store/postgres.ts';
import { ensureTables } from '../store/tables.ts';
import { EmailTakenError } from '../store/users.ts';
import { demoSessionKey, SignedSessionRepo } from './sessions.ts';
import { DemoState, SharedLiveLog } from './shared.ts';

export const DEMO_TABLE_PREFIX = 'kgp-console-demo-';

export const DEMO_ACCOUNTS: { email: string; name: string; role: Role; siteIds: string[] | '*'; vendor?: string }[] = [
  { email: 'admin@demo.kgp.invalid', name: 'Demo Admin', role: 'Admin', siteIds: '*' },
  { email: 'operator@demo.kgp.invalid', name: 'Demo Operator', role: 'Operator', siteIds: SAMPLE_SITES.slice(0, 2).map((s) => s.id) },
  { email: 'viewer@demo.kgp.invalid', name: 'Demo Viewer', role: 'Viewer', siteIds: '*' },
  // A contractor that looks after the street lights, in every town.
  { email: 'vendor@demo.kgp.invalid', name: 'Demo Vendor', role: 'Vendor', siteIds: [], vendor: 'Signify' },
  // Important actions need a second Admin's yes: this is that person.
  { email: 'approver@demo.kgp.invalid', name: 'Demo Approver', role: 'Admin', siteIds: '*' },
];

function checkPassword(password: string) {
  const problem = passwordProblem(password, DEMO_ACCOUNTS[0]!.email);
  if (problem) throw new Error(`DEMO_PASSWORD: ${problem}`);
}

/**
 * Writes the sample fleet, demo accounts and simulated history. Safe to run again: it adds what is
 * missing and sets the demo password on every demo account. With `historyInBackground` it returns as
 * soon as devices and accounts are in, and `history` finishes later (newest days first).
 */
export async function seedDemo(stores: Stores, config: Config, password: string, opts: { now?: number; hourlyHistoryDays?: number; olderDayStepMin?: number; historyInBackground?: boolean; history?: boolean } = {}): Promise<{ history: Promise<void> }> {
  checkPassword(password);
  const now = opts.now ?? Date.now();
  await seedSampleFleet(stores, config);
  const at = new Date(now).toISOString();
  const hash = await hashPassword(password);
  for (const a of DEMO_ACCOUNTS) {
    const id = `usr_demo_${a.email.split('@')[0]}`;
    try {
      await stores.users.create({ id, email: a.email, name: a.name, role: a.role, siteIds: a.siteIds, ...(a.vendor ? { vendor: a.vendor } : {}), passwordHash: hash, mustChangePassword: false, createdAt: at, alertEmails: false });
    } catch (err) {
      if (!(err instanceof EmailTakenError)) throw err;
      await stores.users.setPassword(id, hash, false, at);
    }
  }
  if (opts.history === false) return { history: Promise.resolve() };
  const history = seedSampleHistory(stores, config, { now, hourlyDays: opts.hourlyHistoryDays ?? 7, olderDayStepMin: opts.olderDayStepMin ?? 60 })
    .then(() => stores.audit.append({ id: randomBytes(9).toString('base64url'), at, action: 'Demo data written', result: 'ok', detail: 'Simulated devices, history and demo accounts.' }));
  if (!opts.historyInBackground) await history;
  return { history: history.catch((err: Error) => console.error(`Demo history not written: ${err.message}`)) };
}

/**
 * Commands go to the simulated devices, which behave like the local simulator: legacy devices obey
 * plain ON/OFF and never reply; JSON devices reply on their status topic about a second later.
 * Nothing is sent anywhere else.
 */
class DemoPublisher implements CommandPublisher {
  /** Reporting speeds the console asked for, kept while this copy runs. */
  readonly speeds = new Map<string, { ms: number; until?: number }>();
  constructor(private fleet: Map<string, SimDevice>, private state: DemoState, private clock: () => Date, private stores: Stores) {}

  async publish(topic: string, payload: string): Promise<void> {
    const d = this.fleet.get(topic.split('/')[1] ?? '');
    if (!d || d.mode === 'offline' || d.mode === 'ignore-commands') return;
    if (topic.endsWith('/telemetry/command')) {
      if (payload === 'ON' || payload === 'OFF') await this.state.setOutput(d.slug, payload === 'ON');
      return;
    }
    let cmd: { commandId?: string; action?: string; expiresAt?: string; seconds?: number; forSec?: number; url?: string; version?: string };
    try { cmd = JSON.parse(payload) as typeof cmd; } catch { return; /* malformed: ignored, like real firmware */ }
    if (!cmd.commandId) return;
    const now = this.clock().getTime();
    if (cmd.action === 'ota') { await this.update(d, cmd.commandId, cmd.url ?? '', cmd.version ?? '', now); return; }
    const expired = cmd.expiresAt ? Date.parse(cmd.expiresAt) < now : true;
    if (!expired && cmd.action === 'interval' && Number(cmd.seconds) >= 5) this.speeds.set(d.slug, { ms: Number(cmd.seconds) * 1000, ...(cmd.forSec ? { until: now + Number(cmd.forSec) * 1000 } : {}) });
    let on = (await this.state.outputs()).get(d.slug) ?? d.outputOn;
    if (!expired && (cmd.action === 'on' || cmd.action === 'off')) {
      on = cmd.action === 'on';
      await this.state.setOutput(d.slug, on);
    }
    await this.state.queueReply(now + 1200, `devices/${d.slug}/status`, JSON.stringify({ commandId: cmd.commandId, result: expired ? 'expired' : 'ok', output: on ? 'on' : 'off' }));
  }

  /** An update, as the starter code does it: fetch the file from the given address, report progress, restart on the new version. */
  private async update(d: SimDevice, commandId: string, url: string, version: string, now: number): Promise<void> {
    const say = (after: number, m: Record<string, unknown>) => this.state.queueReply(now + after, `devices/${d.slug}/status`, JSON.stringify({ commandId, ...m }));
    const [, job, device, secret] = /\/api\/fw\/([^/]+)\/([^/]+)\/([^/]+)$/.exec(url) ?? [];
    const got = job && device && secret ? await downloadFirmware({ stores: this.stores, clock: this.clock }, job, device, secret) : null;
    if (!got) { await say(1000, { stage: 'failed', result: 'download_failed' }); return; }
    await say(1000, { stage: 'starting', result: 'ok' });
    for (const [i, progress] of [20, 45, 70, 100].entries()) await say(2500 + i * 1500, { stage: 'downloading', progress });
    await say(8500, { stage: 'installing' });
    await this.state.setFirmware(d.slug, version, now + 12_000);
  }
}

async function mapLimit<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]!); }));
}

export class DemoSimulation {
  private lastSlot = new Map<string, number>();
  private lastRun = 0;
  private running: Promise<void> | undefined;

  constructor(
    private fleet: SimDevice[],
    private state: DemoState,
    private live: SharedLiveLog,
    private deps: { stores: Stores; clock: () => Date; health: IngestHealth; commandDeps: CommandDeps; alertDeps: AlertDeps },
    private intervalMs: number,
    private minGapMs = 1000,
    private speeds?: Map<string, { ms: number; until?: number }>,
  ) {}

  /** The start of the latest time slot of a device. Each device has its own offset, so messages spread out. */
  slotOf(slug: string, now: number): number {
    const asked = this.speeds?.get(slug);
    const ms = asked && (!asked.until || asked.until > now) ? asked.ms : this.intervalMs;
    const offset = Math.floor(hash01(`${slug}|offset`) * ms);
    return Math.floor((now - offset) / ms) * ms + offset;
  }

  /** Brings the shared simulation up to now. One catch-up per copy at a time, at most once a second. */
  catchUp(): Promise<void> {
    if (this.running) return this.running;
    if (this.deps.clock().getTime() - this.lastRun < this.minGapMs) return Promise.resolve();
    this.running = this.run().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run(): Promise<void> {
    const { stores, clock, health, alertDeps, commandDeps } = this.deps;
    const automationDeps: AutomationDeps = { ...commandDeps, ...alertDeps, config: { ...commandDeps.config, ...alertDeps.config } };
    const updateDeps: UpdateDeps = { ...commandDeps, config: alertDeps.config as Config, onUpdateOutcome: (d, version, ok) => updateOutcome(alertDeps, d, version, ok) };
    const now = clock().getTime();
    this.lastRun = now;
    for (const r of await this.state.takeDueReplies()) await deviceStatus(updateDeps, r.topic, r.payload);
    const outputs = await this.state.outputs();
    const updated = await this.state.firmware(now);
    const due = this.fleet.filter((d) => d.mode !== 'offline' && (this.lastSlot.get(d.slug) ?? -1) < this.slotOf(d.slug, now));
    await mapLimit(due, 8, async (d) => {
      // After a quiet spell only the latest slot is sent: the device "reconnects", there is no backfill.
      const slot = this.slotOf(d.slug, now);
      this.lastSlot.set(d.slug, slot);
      if (!(await this.state.claimSlot(d.slug, slot))) return;
      const values = slotValues(d, slot, outputs.get(d.slug) ?? d.outputOn);
      await ingestTelemetry({
        stores, live: this.live, clock, health,
        onReading: async (device, v, receivedAt) => {
          await evaluateReading(alertDeps, device, v, receivedAt);
          await evaluateRules(automationDeps, device, v, receivedAt);
        },
      }, { topic: `devices/${d.slug}/telemetry`, payload: JSON.stringify({ device: d.name, values, ts: Math.floor(slot / 1000), info: simulatedInfo(d.slug, d.network, slot, updated.get(d.slug)) }), receivedAt: new Date(now) });
    });
    await sweepCommands(commandDeps);
    if (await this.state.lease('updates', 2_000)) await runUpdates(updateDeps);
    if (await this.state.lease('approvals', 60_000)) await expireApprovals(alertDeps);
    if (await this.state.lease('offline', 30_000)) await sweepOffline(alertDeps);
    if (await this.state.lease('automation', 15_000)) await runAutomationTick(automationDeps);
    if (await this.state.lease('rollup', 60_000)) await runRollup(stores, new Date(now));
    if (await this.state.lease('retention', 3600_000)) await runRetention({ stores, clock, config: alertDeps.config as Config });
    const { sql, t } = stores.db;
    if (sql && await this.state.lease('expired', 600_000)) await removeExpired(sql, t, new Date(now));
    await this.live.settle();
  }
}

export interface DemoApp { app: App; stores: Stores; config: Config; simulation: DemoSimulation; live: SharedLiveLog; settle(): Promise<void> }

/** The API for one copy of the demo, on a demo database that seedDemo has filled. */
export async function buildDemoApp(o: { config: Config; stores: Stores; clock?: () => Date; logger?: boolean; sessionKey?: Buffer; secretSeed?: Buffer; simulateOnRequest?: boolean }): Promise<DemoApp> {
  const { config, stores } = o;
  // Copies that do not share a database (in-memory) must still accept each other's sign-ins.
  if (o.sessionKey) stores.ephemeral = new SignedSessionRepo(stores.db, o.sessionKey);
  if (!config.demo || !config.tablePrefix.startsWith(DEMO_TABLE_PREFIX)) throw new Error('The demo app needs APP_ENV=demo and the demo tables.');
  const clock = o.clock ?? (() => new Date());
  const secretSeed = o.secretSeed ?? o.sessionKey;
  const quiet = () => { /* demo: nothing to log */ };
  const fleet = createFleet();
  const state = new DemoState(stores.db, clock);
  const live = new SharedLiveLog(stores.db, clock);
  const health = new IngestHealth();
  const publisher = new DemoPublisher(new Map(fleet.map((d) => [d.slug, d])), state, clock, stores);
  const notifier = createNotifier(config, stores, clock, secretSeed);
  const commandDeps: CommandDeps = { stores, clock, publisher, live, config, log: quiet };
  const alertDeps: AlertDeps = { stores, clock, live, email: notifier.email, ...(notifier.push ? { push: notifier.push } : {}), config, log: quiet };
  commandDeps.onOutcome = (c, ok) => commandOutcome(alertDeps, c, ok);
  const simulation = new DemoSimulation(fleet, state, live, { stores, clock, health, commandDeps, alertDeps }, config.defaultIntervalSec * 1000, 1000, publisher.speeds);
  const app = await buildApp({
    config, stores, hub: live, clock, health, publisher, notifier, ...(secretSeed ? { secretSeed } : {}),
    // On hosts that only run while a request is open (Vercel), each request moves the simulation first.
    // An always-running server (serve.ts) moves it on a timer instead, so requests do not wait for it.
    ...(o.simulateOnRequest === false ? {} : { beforeRequest: () => simulation.catchUp() }),
    demoLive: live,
    ...(o.logger === false ? { logger: false } : {}),
  });
  return { app, stores, config, simulation, live, settle: () => live.settle() };
}

/** Demo settings: always APP_ENV=demo on the demo tables. */
export function demoConfig(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): Config {
  return loadConfig({ ...env, APP_ENV: 'demo', DDB_TABLE_PREFIX: DEMO_TABLE_PREFIX, ...extra });
}

/**
 * The demo on its own shared PostgreSQL database (Supabase), which every copy of the function uses. The
 * first copy to start makes the tables and fills them; the others wait for it. `history` ends when the
 * simulated history is in. Changing DEMO_PASSWORD sets the new password on the demo accounts.
 */
export async function openSharedDemo(env: NodeJS.ProcessEnv, opts: { clock?: () => Date; logger?: boolean } = {}): Promise<DemoApp & { history: Promise<void> }> {
  const password = env.DEMO_PASSWORD ?? '';
  checkPassword(password);
  // A free database holds 500 MB: one message a minute per device, and a week of detail.
  const config = demoConfig({ DEFAULT_INTERVAL_SEC: '60', RAW_RETENTION_DAYS: '7', MESSAGE_LOG_DAYS: '1', DATABASE_POOL: '5', ...env });
  if (!config.postgres) throw new Error('DATABASE_URL is missing.');
  const stores = createStores(config);
  const clock = opts.clock ?? (() => new Date());
  const state = new DemoState(stores.db, clock);
  const key = demoSessionKey(password);
  const mark = createHmac('sha256', key).update('seed v1').digest('base64url');
  let history = Promise.resolve();
  const seeded = async () => { try { return await state.seedMark(); } catch (err) { if ((err as { code?: string }).code === '42P01') return undefined; throw err; } };
  if ((await seeded()) !== mark) {
    await ensureTables(stores.db);
    if (await state.lease('seed', 50_000)) {
      const first = (await state.seedMark()) === undefined;
      const s = await seedDemo(stores, config, password, { now: clock().getTime(), historyInBackground: true, history: first });
      await state.setSeedMark(mark);
      history = s.history;
    } else {
      for (let i = 0; i < 40 && (await state.seedMark()) !== mark; i++) await sleep(1000);
    }
  }
  const demo = await buildDemoApp({ config, stores, secretSeed: key, clock, ...(opts.logger === false ? { logger: false } : {}) });
  return { ...demo, history };
}

export interface LocalDemo extends DemoApp { endpoint: string; historyReady: Promise<void>; stop(): Promise<void> }

/**
 * The whole demo in this process (tests, trying it locally): an in-memory database, seeded, with one
 * app on it. Tests can start a second copy on the same `endpoint` with buildDemoApp.
 */
export async function startDemo(opts: { password: string; env?: NodeJS.ProcessEnv; hourlyHistoryDays?: number; clock?: () => Date; intervalSec?: number; logger?: boolean; historyInBackground?: boolean; simulateOnRequest?: boolean }): Promise<LocalDemo> {
  checkPassword(opts.password);
  const ddb = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
  await new Promise<void>((ok, fail) => ddb.once('error', fail).listen(0, '127.0.0.1', ok));
  const endpoint = `http://127.0.0.1:${(ddb.address() as AddressInfo).port}`;
  const config = demoConfig(opts.env ?? {}, { DDB_ENDPOINT: endpoint, ...(opts.intervalSec ? { DEFAULT_INTERVAL_SEC: String(opts.intervalSec) } : {}) });
  const stores = createStores(config);
  await ensureTables(stores.db);
  const { history } = await seedDemo(stores, config, opts.password, { now: (opts.clock ?? (() => new Date()))().getTime(), hourlyHistoryDays: opts.hourlyHistoryDays ?? 7, ...(opts.historyInBackground ? { historyInBackground: true } : {}) });
  const demo = await buildDemoApp({ config, stores, sessionKey: demoSessionKey(opts.password), ...(opts.clock ? { clock: opts.clock } : {}), ...(opts.logger === false ? { logger: false } : {}), ...(opts.simulateOnRequest === false ? { simulateOnRequest: false } : {}) });
  return {
    ...demo, endpoint, historyReady: history,
    async stop() { await history; await demo.settle(); await demo.app.close(); await new Promise<void>((ok) => ddb.close(() => ok())); },
  };
}
