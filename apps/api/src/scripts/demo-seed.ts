/**
 * Creates and fills the hosted demo's database: the five kgp-console-demo-* tables in AWS (no backups;
 * old rows expire), the sample fleet, simulated history and the three demo accounts. SIMULATED DATA.
 * Safe to run again; it also sets the demo accounts' password.
 *
 *   AWS_PROFILE=… DEMO_PASSWORD=… pnpm --filter @kgp/api demo-seed
 *
 * Touches nothing but tables named kgp-console-demo-* (config.ts refuses any other name for the demo).
 */
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';
import { DEMO_TABLE_PREFIX, demoConfig, seedDemo } from '../demo/runtime.ts';

const password = process.env.DEMO_PASSWORD ?? '';
const config = demoConfig(process.env, { AWS_REGION: process.env.DEMO_AWS_REGION ?? 'ap-south-1' });
if (config.ddbEndpoint) console.log(`Using the local database at ${config.ddbEndpoint}.`);
else console.log(`Using AWS DynamoDB in ${config.region}, tables ${DEMO_TABLE_PREFIX}*.`);
const stores = createStores(config);
await ensureTables(stores.db, { pitr: false, waitForActive: !config.ddbEndpoint });
console.log('Tables ready. Writing the sample fleet, history and demo accounts …');
await seedDemo(stores, config, password, { hourlyHistoryDays: 35, olderDayStepMin: 15 });
console.log('Done. Sign in as admin@demo.kgp.invalid, vendor@demo.kgp.invalid, operator@demo.kgp.invalid or viewer@demo.kgp.invalid.');
