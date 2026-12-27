import { randomBytes } from 'node:crypto';
import type { Stores } from '../store/index.ts';
import { generateOneTimePassword, hashPassword } from './password.ts';

export const looksLikeEmail = (s: string) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);

/** An Admin made from the command line. Returns the one-time password, which must be changed at first sign-in. */
export async function createAdmin(stores: Stores, email: string, name: string): Promise<string> {
  const password = generateOneTimePassword();
  const now = new Date().toISOString();
  const id = `usr_${randomBytes(9).toString('base64url')}`;
  await stores.users.create({
    id, email, name, role: 'Admin', siteIds: '*',
    passwordHash: await hashPassword(password), mustChangePassword: true, createdAt: now,
  });
  await stores.audit.append({ id: randomBytes(9).toString('base64url'), at: now, action: 'User created (command line)', result: 'ok', detail: `Admin ${email}`, userId: id, userName: name });
  return password;
}
