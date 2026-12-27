/**
 * Creates the first Admin. Prints a one-time password once; it must be changed at first sign-in.
 *   pnpm create-admin --email admin@example.com --name "Admin Name"
 */
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.ts';
import { createAdmin, looksLikeEmail } from '../domain/first-admin.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';
import { EmailTakenError } from '../store/users.ts';

const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' } } });
if (!values.email || !values.name || !looksLikeEmail(values.email)) {
  console.error('Usage: pnpm create-admin --email person@example.com --name "Full Name"');
  process.exit(1);
}
const config = loadConfig();
const stores = createStores(config);
if (!config.production) await ensureTables(stores.db);
try {
  const password = await createAdmin(stores, values.email, values.name);
  console.log(`\nAdmin created: ${values.email}`);
  console.log(`One-time password (shown once, must be changed at first sign-in): ${password}\n`);
} catch (err) {
  if (err instanceof EmailTakenError) { console.error('A user with this email already exists.'); process.exit(1); }
  throw err;
}
await stores.db.sql?.end();
