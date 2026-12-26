import { loadConfig } from './config.ts';
import { evaluateReading, sweepOffline, type AlertDeps } from './domain/alerts.ts';
import { handleStatusMessage, sweepCommands, type CommandDeps } from './domain/commands.ts';
import { IngestHealth } from './domain/ingest.ts';
import { runRollup } from './domain/rollup.ts';
import { buildApp } from './http/app.ts';
import { LiveHub } from './live/push.ts';
import { startLocalBridge } from './mqtt/bridge.ts';
import { MqttCommandPublisher } from './mqtt/publisher.ts';
import { createNotifier } from './notify/notifier.ts';
import { createStores } from './store/index.ts';
import { ensureTables } from './store/tables.ts';

const config = loadConfig();
const stores = createStores(config);
const hub = new LiveHub(1000);
const health = new IngestHealth();
const clock = () => new Date();

if (!config.production) await ensureTables(stores.db);
// Locally the API publishes commands to the local broker. In AWS this becomes the IoT Data Plane (Phase 7).
const publisher = await MqttCommandPublisher.connect(config.mqttUrl);
const notifier = createNotifier(config, stores, clock);
const app = await buildApp({ config, stores, hub, clock, health, publisher, notifier });
const log = (m: string) => app.log.info(m);
const warn = (m: string) => app.log.warn(m);

const commandDeps: CommandDeps = { stores, clock, publisher, live: hub, config, log: warn };
const alertDeps: AlertDeps = { stores, clock, live: hub, email: notifier.email, config, log: warn };

if (config.startLocalBridge) {
  await startLocalBridge(config.mqttUrl, config.telemetryTopicFilter, {
    stores, live: hub, clock, health,
    onReading: (device, values, receivedAt) => evaluateReading(alertDeps, device, values, receivedAt),
  }, log, [{ filter: config.commands.statusFilter, handle: (topic, payload) => handleStatusMessage(commandDeps, topic, payload) }]);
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
every(30_000, 'offline alerts', () => sweepOffline(alertDeps));

await app.listen({ port: config.port, host: '127.0.0.1' });
log(`API ready on http://localhost:${config.port}  (environment: ${config.env}${config.simulatorEnabled ? ', simulated devices allowed' : ''}, email: ${config.email.transport})`);
