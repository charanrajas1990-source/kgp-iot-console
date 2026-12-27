import { createHmac, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { MqttClient } from 'mqtt';
import { loadConfig } from './config.ts';
import { commandOutcome, updateOutcome, evaluateReading, sweepOffline, type AlertDeps } from './domain/alerts.ts';
import { evaluateRules, runAutomationTick, type AutomationDeps } from './domain/automation.ts';
import { sweepCommands, type CommandDeps } from './domain/commands.ts';
import { expireApprovals } from './domain/approvals.ts';
import { deviceStatus, runUpdates, type UpdateDeps } from './domain/updates.ts';
import { IngestHealth, ingestTelemetry, type IngestDeps } from './domain/ingest.ts';
import { runRetention } from './domain/retention.ts';
import { runRollup } from './domain/rollup.ts';
import { buildApp } from './http/app.ts';
import { LiveHub } from './live/push.ts';
import { startLocalBridge } from './mqtt/bridge.ts';
import { ClientDevices, clientSubscriptions, TranslatingPublisher } from './mqtt/client-devices.ts';
import { MqttCommandPublisher } from './mqtt/publisher.ts';
import { createNotifier } from './notify/notifier.ts';
import { createStores } from './store/index.ts';
import { Leases } from './store/leases.ts';
import { removeExpired } from './store/postgres.ts';
import { ensureTables } from './store/tables.ts';

const config = loadConfig();
const stores = createStores(config);
const hub = new LiveHub(1000);
const health = new IngestHealth();
const clock = () => new Date();

if (!config.production) await ensureTables(stores.db);
// On the server the broker may start a little later than this process.
async function reachBroker() {
  for (let i = 0; ; i++) {
    try { return await MqttCommandPublisher.connect(config.mqttUrl, config.mqttLogin); } catch (err) {
      if (!config.server || i >= 60) throw err;
      if (i % 12 === 0) console.warn(`waiting for the broker: ${(err as Error).message}`);
      await sleep(5000);
    }
  }
}
const mqttPublisher = await reachBroker();
const clientDevices = new ClientDevices();
const publisher = new TranslatingPublisher(mqttPublisher, clientDevices);
// On a laptop the password-sealing and notification keys last as long as this process; browsers fetch the new ones.
// On the server they are made from the database address, as on Vercel (hosted/runtime.ts), so moving there changes nothing.
const secretSeed = config.server ? createHmac('sha256', config.postgres!.url).update('kgp-console server key v1').digest() : randomBytes(32);
const notifier = createNotifier(config, stores, clock, secretSeed, (m) => app.log.warn(m));
let receiver: MqttClient | undefined;
let database = { at: 0, ok: false };
/** What monitoring asks every minute; the database is asked at most every 20 seconds, whoever calls. */
const checks = async () => {
  if (Date.now() - database.at > 20_000) {
    database = { ...database, at: Date.now() };
    const ok = await Promise.race([stores.db.sql!.query('SELECT 1').then(() => true, () => false), sleep(5000, false)]);
    database = { at: Date.now(), ok };
  }
  return { broker: mqttPublisher.connected(), receiver: Boolean(receiver?.connected), database: database.ok };
};
const app = await buildApp({ config, stores, hub, clock, health, publisher, notifier, secretSeed, ...(config.server ? { checks } : {}) });
const log = (m: string) => app.log.info(m);
const warn = (m: string) => app.log.warn(m);

const commandDeps: CommandDeps = { stores, clock, publisher, live: hub, config, log: warn };
const alertDeps: AlertDeps = { stores, clock, live: hub, email: notifier.email, ...(notifier.push ? { push: notifier.push } : {}), config, log: warn };
commandDeps.onOutcome = (c, ok) => commandOutcome(alertDeps, c, ok);
const automationDeps: AutomationDeps = { ...commandDeps, ...alertDeps, config };
const updateDeps: UpdateDeps = { ...commandDeps, config, onUpdateOutcome: (d, version, ok) => updateOutcome(alertDeps, d, version, ok) };

if (config.startLocalBridge) {
  const ingestDeps: IngestDeps = {
    stores, live: hub, clock, health,
    onReading: async (device, values, receivedAt) => {
      await evaluateReading(alertDeps, device, values, receivedAt);
      await evaluateRules(automationDeps, device, values, receivedAt);
    },
  };
  receiver = await startLocalBridge(config.mqttUrl, config.telemetryTopicFilter, ingestDeps, log, [
    { filter: config.commands.statusFilter, handle: (topic, payload) => deviceStatus(updateDeps, topic, payload) },
    ...clientSubscriptions(clientDevices, (m) => ingestTelemetry(ingestDeps, { ...m, receivedAt: new Date() }), (m) => deviceStatus(updateDeps, m.topic, m.payload)),
  ], config.mqttLogin);
}

// With the real database, a job is claimed there first: while the website moves from Vercel to this server, both run.
const leases = config.server ? new Leases(stores.db, clock) : undefined;
/** Runs `fn` every `ms`, never two at once, logging failures. The names of shared jobs are those of hosted/runtime.ts. */
function every(ms: number, name: string, fn: () => Promise<unknown>) {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try { if (!leases || await leases.lease(name, ms - 200)) await fn(); } catch (err) { app.log.error(err, `${name} failed`); } finally { busy = false; }
  };
  setInterval(run, ms).unref();
  void run();
}
every(60_000, 'rollup', () => runRollup(stores, clock()));
every(1_000, 'commands', () => sweepCommands(commandDeps));
every(2_000, 'updates', () => runUpdates(updateDeps));
every(60_000, 'approvals', () => expireApprovals(alertDeps));
every(30_000, 'offline', () => sweepOffline(alertDeps));
every(3600_000, 'retention', () => runRetention({ stores, clock, config }));
const { sql, t: tables } = stores.db;
if (sql) every(600_000, 'expired', () => removeExpired(sql, tables, clock()));
every(15_000, 'automation', () => runAutomationTick(automationDeps));

await app.listen({ port: config.port, host: '127.0.0.1' });
log(`API ready on http://localhost:${config.port}  (environment: ${config.env}${config.simulatorEnabled ? ', simulated devices allowed' : ''}, email: ${config.email.transport})`);

// A new version or a restart: finish what is running, then stop.
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => {
  void Promise.race([(async () => { await app.close(); await receiver?.endAsync(); await mqttPublisher.close(); await stores.db.sql?.end(); })(), sleep(8000)]).then(() => process.exit(0), () => process.exit(1));
});
