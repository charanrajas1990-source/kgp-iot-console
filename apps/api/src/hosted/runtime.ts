/**
 * The real console on a host that runs several copies of the server, each only while requests come in
 * (Vercel Functions, Mumbai), on one PostgreSQL (Supabase, Mumbai). Nothing here is simulated.
 *
 * What this host cannot do: hold a connection to a message broker. Until the always-running receiver
 * exists (client scope 14, DEP-02), no device can report and every command is refused with the reason.
 * Timed jobs run after answers, so they wait while nobody uses the console.
 */
import { createHmac } from 'node:crypto';
import { loadConfig, type Config } from '../config.ts';
import { commandOutcome, sweepOffline, updateOutcome, type AlertDeps } from '../domain/alerts.ts';
import { expireApprovals } from '../domain/approvals.ts';
import { runAutomationTick } from '../domain/automation.ts';
import { sweepCommands, type CommandDeps } from '../domain/commands.ts';
import { IngestHealth } from '../domain/ingest.ts';
import { runRetention } from '../domain/retention.ts';
import { runRollup } from '../domain/rollup.ts';
import { runUpdates, type UpdateDeps } from '../domain/updates.ts';
import { buildApp, type App } from '../http/app.ts';
import { SharedLiveLog } from '../live/shared-log.ts';
import { NoBroker } from '../mqtt/publisher.ts';
import { createNotifier } from '../notify/notifier.ts';
import { createStores, type Stores } from '../store/index.ts';
import { Leases } from '../store/leases.ts';
import { removeExpired } from '../store/postgres.ts';

export const LIVE_TABLE_PREFIX = 'kgp-console-prod-';

export interface HostedApp {
  app: App; stores: Stores; config: Config;
  /** Live-update rows still being written. */
  settle(): Promise<void>;
  /** Timed jobs that are due, each by one copy only. */
  jobs(): Promise<void>;
}

export function hostedConfig(env: NodeJS.ProcessEnv): Config {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL;
  return loadConfig({
    DATABASE_POOL: '5', ...(host ? { WEB_ORIGIN: `https://${host}` } : {}), ...env,
    APP_ENV: 'production', HOSTING: 'vercel', DDB_TABLE_PREFIX: LIVE_TABLE_PREFIX,
  });
}

export async function buildHostedApp(env: NodeJS.ProcessEnv, opts: { clock?: () => Date; logger?: boolean } = {}): Promise<HostedApp> {
  const config = hostedConfig(env);
  const clock = opts.clock ?? (() => new Date());
  const stores = createStores(config);
  const log = (m: string) => console.warn(m);
  // The same in every copy, and known only to the server. It changes if the database password changes:
  // open pages fetch the new key by themselves, and phones must turn notifications on again.
  const secretSeed = createHmac('sha256', config.postgres!.url).update('kgp-console server key v1').digest();
  const live = new SharedLiveLog(stores.db, clock, log);
  const publisher = new NoBroker();
  const notifier = createNotifier(config, stores, clock, secretSeed, log);
  const commandDeps: CommandDeps = { stores, clock, publisher, live, config, log };
  const alertDeps: AlertDeps = { stores, clock, live, email: notifier.email, ...(notifier.push ? { push: notifier.push } : {}), config, log };
  commandDeps.onOutcome = (c, ok) => commandOutcome(alertDeps, c, ok);
  const updateDeps: UpdateDeps = { ...commandDeps, config, onUpdateOutcome: (d, version, ok) => updateOutcome(alertDeps, d, version, ok) };
  const app = await buildApp({ config, stores, hub: live, clock, health: new IngestHealth(), publisher, notifier, secretSeed, liveLog: live, ...(opts.logger === false ? { logger: false } : {}) });

  const { sql, t } = stores.db;
  const work: [name: string, ms: number, run: () => Promise<unknown>][] = [
    ['commands', 5_000, () => sweepCommands(commandDeps)],
    ['updates', 5_000, () => runUpdates(updateDeps)],
    ['automation', 15_000, () => runAutomationTick({ ...commandDeps, ...alertDeps, config })],
    ['offline', 30_000, () => sweepOffline(alertDeps)],
    ['approvals', 60_000, () => expireApprovals(alertDeps)],
    ['rollup', 60_000, () => runRollup(stores, clock())],
    ['expired', 600_000, () => removeExpired(sql!, t, clock())],
    ['retention', 3600_000, () => runRetention({ stores, clock, config })],
  ];
  const leases = new Leases(stores.db, clock);
  const asked = new Map<string, number>();
  let running: Promise<void> | undefined;
  const run = async () => {
    for (const [name, ms, fn] of work) {
      const now = clock().getTime();
      if (now - (asked.get(name) ?? 0) < ms) continue; // this copy asked within the period: no need to ask the database
      asked.set(name, now);
      try { if (await leases.lease(name, ms)) await fn(); } catch (err) { log(`${name} failed: ${(err as Error).message}`); }
    }
    await live.settle();
  };
  return { app, stores, config, settle: () => live.settle(), jobs: () => (running ??= run().finally(() => { running = undefined; })) };
}
