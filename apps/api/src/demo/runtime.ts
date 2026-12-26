/**
 * The hosted demo (APP_ENV=demo), for showing the console without AWS. SIMULATED DATA ONLY.
 *
 * Everything runs inside one serverless function instance:
 * - an in-memory DynamoDB emulator on 127.0.0.1 (lost when the instance stops, so data resets);
 * - the sample fleet from the client's reference file, with simulated history for billing and charts;
 * - simulated devices that send readings and answer commands. Serverless functions sleep between
 *   requests, so the simulation catches up at the start of each request instead of on timers;
 * - three demo accounts (Admin, Operator for two sites, Viewer) sharing the password in DEMO_PASSWORD.
 *
 * It never connects to a real device, broker, database or email service. config.ts refuses demo
 * settings that point anywhere else, and production refuses simulated devices.
 */
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
// dynalite ships no types.
// @ts-expect-error untyped module
import dynalite from 'dynalite';
import { SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { createFleet, payloadFor, step, type SimDevice } from '@kgp/simulator/fleet';
import { loadConfig, type Config } from '../config.ts';
import { seedSampleFleet, seedSampleHistory } from '../dev/sample-data.ts';
import { evaluateReading, sweepOffline, type AlertDeps } from '../domain/alerts.ts';
import { handleStatusMessage, sweepCommands, type CommandDeps } from '../domain/commands.ts';
import { IngestHealth, ingestTelemetry } from '../domain/ingest.ts';
import { hashPassword, passwordProblem } from '../domain/password.ts';
import { runRollup } from '../domain/rollup.ts';
import { buildApp, type App } from '../http/app.ts';
import { LiveHub } from '../live/push.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import { createNotifier } from '../notify/notifier.ts';
import { createStores, type Stores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';

export const DEMO_ACCOUNTS = [
  { email: 'admin@demo.kgp.invalid', name: 'Demo Admin', role: 'Admin' as const, siteIds: '*' as const },
  { email: 'operator@demo.kgp.invalid', name: 'Demo Operator', role: 'Operator' as const, siteIds: SAMPLE_SITES.slice(0, 2).map((s) => s.id) },
  { email: 'viewer@demo.kgp.invalid', name: 'Demo Viewer', role: 'Viewer' as const, siteIds: '*' as const },
];

interface Reply { at: number; topic: string; payload: string }

/**
 * Commands go to the simulated devices, which behave like the local simulator: legacy devices obey
 * plain ON/OFF and never reply; JSON devices reply on their status topic about a second later.
 * Nothing is sent anywhere else.
 */
class DemoPublisher implements CommandPublisher {
  replies: Reply[] = [];
  constructor(private fleet: Map<string, SimDevice>, private clock: () => Date) {}

  async publish(topic: string, payload: string): Promise<void> {
    const d = this.fleet.get(topic.split('/')[1] ?? '');
    if (!d || d.mode === 'offline' || d.mode === 'ignore-commands') return;
    if (topic.endsWith('/telemetry/command')) {
      if (payload === 'ON') d.outputOn = true;
      else if (payload === 'OFF') d.outputOn = false;
      return;
    }
    try {
      const cmd = JSON.parse(payload) as { commandId?: string; action?: string; expiresAt?: string };
      if (!cmd.commandId) return;
      const now = this.clock().getTime();
      const expired = cmd.expiresAt ? Date.parse(cmd.expiresAt) < now : true;
      if (!expired && cmd.action === 'on') d.outputOn = true;
      if (!expired && cmd.action === 'off') d.outputOn = false;
      this.replies.push({ at: now + 1200, topic: `devices/${d.slug}/status`, payload: JSON.stringify({ commandId: cmd.commandId, result: expired ? 'expired' : 'ok', output: d.outputOn ? 'on' : 'off' }) });
    } catch { /* malformed: ignored, like real firmware */ }
  }
}

export class DemoSimulation {
  private next = new Map<string, number>();
  private lastOffline = 0;
  private lastRollup = 0;
  private running: Promise<void> | undefined;

  constructor(
    private fleet: SimDevice[],
    private publisher: DemoPublisher,
    private deps: { stores: Stores; hub: LiveHub; clock: () => Date; health: IngestHealth; config: Config; commandDeps: CommandDeps; alertDeps: AlertDeps },
    private intervalMs: number,
    private rand = Math.random,
  ) {
    // The first round of readings goes out over the first few seconds, like devices waking up.
    const now = deps.clock().getTime();
    for (const d of fleet) this.next.set(d.slug, now + this.rand() * 3000);
  }

  /** Brings the simulation up to now. Never runs twice at once; callers share the running catch-up. */
  catchUp(): Promise<void> {
    this.running ??= this.run().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run(): Promise<void> {
    const { stores, hub, clock, health, alertDeps, commandDeps } = this.deps;
    const now = clock().getTime();
    const due = this.publisher.replies.filter((r) => r.at <= now);
    this.publisher.replies = this.publisher.replies.filter((r) => r.at > now);
    for (const r of due) await handleStatusMessage(commandDeps, r.topic, r.payload);
    for (const d of this.fleet) {
      const at = this.next.get(d.slug) ?? 0;
      if (at > now) continue;
      // After a long sleep only one reading is sent: the device "reconnects", there is no backfill.
      this.next.set(d.slug, now + this.intervalMs * (0.9 + this.rand() * 0.2));
      if (d.mode === 'offline') continue;
      step(d, this.rand);
      await ingestTelemetry({
        stores, live: hub, clock, health,
        onReading: (device, values, receivedAt) => evaluateReading(alertDeps, device, values, receivedAt),
      }, { topic: `devices/${d.slug}/telemetry`, payload: payloadFor(d, false), receivedAt: new Date(now) });
    }
    await sweepCommands(commandDeps);
    if (now - this.lastOffline >= 30_000) { this.lastOffline = now; await sweepOffline(alertDeps); }
    if (now - this.lastRollup >= 60_000) { this.lastRollup = now; await runRollup(stores, new Date(now)); }
  }
}

export interface DemoRuntime { app: App; stores: Stores; config: Config; simulation: DemoSimulation; stop(): Promise<void> }

/**
 * Starts the demo inside this process. `password` is the demo accounts' shared password (DEMO_PASSWORD).
 * `historyDays` limits the hourly history written at start, to keep cold starts short.
 */
export async function startDemo(opts: { password: string; env?: NodeJS.ProcessEnv; hourlyHistoryDays?: number; clock?: () => Date; intervalSec?: number; logger?: boolean }): Promise<DemoRuntime> {
  const problem = passwordProblem(opts.password, DEMO_ACCOUNTS[0]!.email);
  if (problem) throw new Error(`DEMO_PASSWORD: ${problem}`);
  const ddb = dynalite({ createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
  await new Promise<void>((ok, fail) => ddb.once('error', fail).listen(0, '127.0.0.1', ok));
  const port = (ddb.address() as AddressInfo).port;
  const config = loadConfig({
    ...(opts.env ?? {}),
    APP_ENV: 'demo',
    DDB_ENDPOINT: `http://127.0.0.1:${port}`,
    DDB_TABLE_PREFIX: 'kgp-console-demo-',
    ...(opts.intervalSec ? { DEFAULT_INTERVAL_SEC: String(opts.intervalSec) } : {}),
  });
  const clock = opts.clock ?? (() => new Date());
  const stores = createStores(config);
  await ensureTables(stores.db);
  await seedSampleFleet(stores, config);
  await seedSampleHistory(stores, config, { now: clock().getTime(), hourlyDays: opts.hourlyHistoryDays ?? 7 });
  const created = clock().toISOString();
  const hash = await hashPassword(opts.password);
  for (const a of DEMO_ACCOUNTS) {
    await stores.users.create({ id: `usr_demo_${a.role.toLowerCase()}`, email: a.email, name: a.name, role: a.role, siteIds: a.siteIds, passwordHash: hash, mustChangePassword: false, createdAt: created, alertEmails: false });
  }
  await stores.audit.append({ id: randomBytes(9).toString('base64url'), at: created, action: 'Demo started', result: 'ok', detail: 'Simulated data. Resets when the demo restarts.' });

  const fleet = createFleet();
  const hub = new LiveHub(1000);
  const health = new IngestHealth();
  const publisher = new DemoPublisher(new Map(fleet.map((d) => [d.slug, d])), clock);
  const notifier = createNotifier(config, stores, clock);
  const quiet = () => { /* demo: nothing to log */ };
  const commandDeps: CommandDeps = { stores, clock, publisher, live: hub, config, log: quiet };
  const alertDeps: AlertDeps = { stores, clock, live: hub, email: notifier.email, config, log: quiet };
  const simulation = new DemoSimulation(fleet, publisher, { stores, hub, clock, health, config, commandDeps, alertDeps }, config.defaultIntervalSec * 1000);
  const app = await buildApp({
    config, stores, hub, clock, health, publisher, notifier,
    beforeRequest: () => simulation.catchUp(),
    ...(opts.logger === false ? { logger: false } : {}),
  });
  return {
    app, stores, config, simulation,
    async stop() { hub.stop(); await app.close(); await new Promise<void>((ok) => ddb.close(() => ok())); },
  };
}
