/**
 * Development only: fills in simulated history so billing, reports and analytics have finished
 * months to work on (see seedSampleHistory). Refuses to run in production.
 *
 *   pnpm --filter @kgp/api seed-history
 */
import { loadConfig } from '../config.ts';
import { seedSampleHistory } from '../dev/sample-data.ts';
import { createStores } from '../store/index.ts';

const config = loadConfig();
if (config.production || !config.simulatorEnabled) {
  console.error('Simulated history is only allowed in development (APP_ENV=local, SIMULATOR_ENABLED=true).');
  process.exit(1);
}
const r = await seedSampleHistory(createStores(config), config, { onDevice: () => process.stdout.write('.') });
console.log(`\nWrote ${r.written} simulated device-days (${r.from} to ${r.to}) for ${r.devices} simulated devices.`);
