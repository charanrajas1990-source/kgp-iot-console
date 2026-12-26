/**
 * Creates the first Admin. Prints a one-time password once; it must be changed at first sign-in.
 *   pnpm create-admin --email admin@example.com --name "Admin Name"
 */
import { parseArgs } from 'node:util';
import { randomBytes } from 'node:crypto';
import { loadConfig } from '../config.ts';
import { generateOneTimePassword, hashPassword } from '../domain/password.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';
import { EmailTakenError } from '../store/users.ts';

const { values } = parseArgs({ options: { email: { type: 'string' }, name: { type: 'string' } } });
if (!values.email || !values.name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(values.email)) {
  console.error('Usage: pnpm create-admin --email person@example.com --name "Full Name"');
  process.exit(1);
}
const config = loadConfig();
const stores = createStores(config);
if (!config.production) await ensureTables(stores.db);
const password = generateOneTimePassword();
const now = new Date().toISOString();
try {
  const id = `usr_${randomBytes(9).toString('base64url')}`;
  await stores.users.create({
    id, email: values.email, name: values.name, role: 'Admin', siteIds: '*',
    passwordHash: await hashPassword(password), mustChangePassword: true, createdAt: now,
  });
  await stores.audit.append({ id: randomBytes(9).toString('base64url'), at: now, action: 'User created (command line)', result: 'ok', detail: `Admin ${values.email}`, userId: id, userName: values.name });
  console.log(`\nAdmin created: ${values.email}`);
  console.log(`One-time password (shown once, must be changed at first sign-in): ${password}\n`);
} catch (err) {
  if (err instanceof EmailTakenError) { console.error('A user with this email already exists.'); process.exit(1); }
  throw err;
}
