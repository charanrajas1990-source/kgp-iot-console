import { randomBytes } from 'node:crypto';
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
import { removeExpired } from './store/postgres.ts';
import { ensureTables } from './store/tables.ts';

const config = loadConfig();
const stores = createStores(config);
const hub = new LiveHub(1000);
const health = new IngestHealth();
const clock = () => new Date();

if (!config.production) await ensureTables(stores.db);
// Locally the API publishes commands to the local broker. In AWS this becomes the IoT Data Plane (Phase 7).
const clientDevices = new ClientDevices();
const publisher = new TranslatingPublisher(await MqttCommandPublisher.connect(config.mqttUrl), clientDevices);
// On a laptop the password-sealing and notification keys last as long as this process; browsers fetch the new ones.
const secretSeed = randomBytes(32);
const notifier = createNotifier(config, stores, clock, secretSeed, (m) => app.log.warn(m));
const app = await buildApp({ config, stores, hub, clock, health, publisher, notifier, secretSeed });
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
  await startLocalBridge(config.mqttUrl, config.telemetryTopicFilter, ingestDeps, log, [
    { filter: config.commands.statusFilter, handle: (topic, payload) => deviceStatus(updateDeps, topic, payload) },
    ...clientSubscriptions(clientDevices, (m) => ingestTelemetry(ingestDeps, { ...m, receivedAt: new Date() }), (m) => deviceStatus(updateDeps, m.topic, m.payload)),
  ]);
}

/** Runs `fn` every `ms`, never two at once, logging failures. Local stand-in for EventBridge schedules. */
function every(ms: number, name: string, fn: () => Promise<unknown>) {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } catch (err) { app.log.error(err, `${name} failed`); } finally { busy = false; }
  };
  setInterval(run, ms).unref();
  void run();
}
every(60_000, 'rollup', () => runRollup(stores, clock()));
every(1_000, 'command timeouts', () => sweepCommands(commandDeps));
every(2_000, 'firmware updates', () => runUpdates(updateDeps));
every(60_000, 'approvals', () => expireApprovals(alertDeps));
every(30_000, 'offline alerts', () => sweepOffline(alertDeps));
every(3600_000, 'data keeping', () => runRetention({ stores, clock, config }));
const { sql, t: tables } = stores.db;
if (sql) every(600_000, 'expired records', () => removeExpired(sql, tables, clock()));
every(15_000, 'schedules', () => runAutomationTick(automationDeps));

await app.listen({ port: config.port, host: '127.0.0.1' });
log(`API ready on http://localhost:${config.port}  (environment: ${config.env}${config.simulatorEnabled ? ', simulated devices allowed' : ''}, email: ${config.email.transport})`);
