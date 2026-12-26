/**
 * Local development infrastructure without Docker:
 *   - an MQTT broker (Aedes) on 1883, standing in for Mosquitto / AWS IoT Core
 *   - a DynamoDB emulator (dynalite) on 8000, standing in for DynamoDB Local / DynamoDB
 *
 * Development only. Data is kept in ./.data/dynalite so a restart keeps history.
 * With Docker installed, `docker compose up` replaces this process.
 */
import { createServer } from 'node:net';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Aedes } from 'aedes';
// dynalite ships no types.
// @ts-expect-error untyped module
import dynalite from 'dynalite';

const MQTT_PORT = Number(process.env.MQTT_PORT ?? 1883);
const DDB_PORT = Number(process.env.DDB_PORT ?? 8000);
const inMemory = process.argv.includes('--memory');
const dataDir = resolve(process.env.DATA_DIR ?? fileURLToPath(new URL('../../../.data/dynalite', import.meta.url)));

export async function startLocalInfra(opts: { mqttPort?: number; ddbPort?: number; memory?: boolean } = {}) {
  const mqttPort = opts.mqttPort ?? MQTT_PORT;
  const ddbPort = opts.ddbPort ?? DDB_PORT;
  const broker = await Aedes.createBroker();
  const mqttServer = createServer(broker.handle);
  await new Promise<void>((ok, fail) => mqttServer.once('error', fail).listen(mqttPort, ok));

  const memory = opts.memory ?? inMemory;
  if (!memory) mkdirSync(dataDir, { recursive: true });
  const ddb = dynalite(memory ? { createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 } : { path: dataDir, createTableMs: 0, deleteTableMs: 0, updateTableMs: 0 });
  await new Promise<void>((ok, fail) => ddb.once('error', fail).listen(ddbPort, ok));

  return {
    mqttPort,
    ddbPort,
    async stop() {
      await new Promise<void>((ok) => broker.close(() => ok()));
      await new Promise<void>((ok) => mqttServer.close(() => ok()));
      await new Promise<void>((ok) => ddb.close(() => ok()));
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const infra = await startLocalInfra();
  console.log(`[local-infra] MQTT broker   mqtt://localhost:${infra.mqttPort}   (development only, no TLS)`);
  console.log(`[local-infra] DynamoDB emu  http://localhost:${infra.ddbPort}   data: ${inMemory ? 'in memory' : dataDir}`);
  const stop = async () => { await infra.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
