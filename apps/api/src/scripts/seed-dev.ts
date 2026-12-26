/**
 * Development seed: the 5 sites and 34 sample devices from the client's reference HTML.
 * Every device is marked `simulated: true` and shows a "Simulated" label. Refuses to run in production.
 */
import { SAMPLE_DEVICES, SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { loadConfig } from '../config.ts';
import { seedSampleFleet } from '../dev/sample-data.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';

const config = loadConfig();
if (config.production || !config.simulatorEnabled) {
  console.error('Seeding simulated devices is only allowed in development (APP_ENV=local, SIMULATOR_ENABLED=true).');
  process.exit(1);
}
const stores = createStores(config);
await ensureTables(stores.db);
const { added, updated } = await seedSampleFleet(stores, config);
if (updated) console.log(`Switched ${updated} simulated devices to the JSON command format (development only).`);
console.log(`Seeded ${SAMPLE_SITES.length} sites and ${added} new simulated devices (${SAMPLE_DEVICES.length - added} already existed).`);
