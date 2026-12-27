/**
 * Development only: creates (or resets) the browser-test Admin and writes its generated
 * password to .data/e2e-user.json (git-ignored). Refused in production.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DeleteCommand } from '@aws-sdk/lib-dynamodb';
import { loadConfig } from '../config.ts';
import { LOGIN_LIMITS } from '../domain/auth.ts';
import { hashPassword } from '../domain/password.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';

const config = loadConfig();
if (config.production || !config.simulatorEnabled) {
  console.error('Refused: the browser-test user exists only in local development.');
  process.exit(1);
}
const stores = createStores(config);
await ensureTables(stores.db);
const now = new Date().toISOString();
/** The Admin who does the work, and a second one who approves it (scope 8). */
async function admin(email: string, name: string) {
  const password = `e2e-${randomBytes(12).toString('base64url')}`;
  const hash = await hashPassword(password);
  const existing = await stores.users.getByEmail(email);
  if (existing) await stores.users.setPassword(existing.id, hash, false, now);
  else await stores.users.create({ id: `usr_${randomBytes(9).toString('base64url')}`, email, name, role: 'Admin', siteIds: '*', passwordHash: hash, mustChangePassword: false, createdAt: now });
  return { email, password };
}
const user = await admin('e2e-admin@kgp.test', 'Test Admin');
const approver = await admin('e2e-approver@kgp.test', 'Test Approver');
// Clear this machine's sign-in counters so repeated test runs are not locked out (local only).
const win = Math.floor(Date.now() / 1000 / LOGIN_LIMITS.windowSec);
for (const key of [`login-email#${user.email}`, `login-email#${approver.email}`, 'login-ip#127.0.0.1', 'login-ip#::1', 'login-ip#::ffff:127.0.0.1']) {
  await stores.db.doc.send(new DeleteCommand({ TableName: stores.db.t.ephemeral, Key: { PK: `RL#${key}#${win}`, SK: 'RL' } }));
}
const dir = fileURLToPath(new URL('../../../../.data/', import.meta.url));
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}e2e-user.json`, JSON.stringify({ ...user, approver }), { mode: 0o600 });
console.log(`Browser-test user ready: ${user.email} and ${approver.email} (passwords written to .data/e2e-user.json)`);
