import { createHash, randomBytes } from 'node:crypto';
import type { Principal } from '@kgp/shared';
import type { Config } from '../config.ts';
import type { Session } from '../store/ephemeral.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from './password.ts';

export const sha256 = (s: string) => createHash('sha256').update(s).digest('base64url');
const token = () => randomBytes(32).toString('base64url');
const id = () => randomBytes(9).toString('base64url');

export interface AuthDeps {
  stores: Stores;
  config: Pick<Config, 'sessionIdleMs' | 'sessionMaxMs'>;
  clock: () => Date;
}

export interface AuthedUser extends Principal {
  id: string;
  name: string;
  email: string;
  mustChangePassword: boolean;
}

export const toPrincipal = (u: User): AuthedUser => ({
  id: u.id, name: u.name, email: u.email, role: u.role, siteIds: u.siteIds, mustChangePassword: u.mustChangePassword,
});

export const LOGIN_LIMITS = { perIp: 20, perEmail: 5, windowSec: 15 * 60 };

export type LoginResult =
  | { ok: true; token: string; session: Session; user: User }
  | { ok: false; reason: 'invalid' | 'rate_limited' | 'disabled' };

export async function login(deps: AuthDeps, email: string, password: string, meta: { ip?: string; userAgent?: string }): Promise<LoginResult> {
  const now = deps.clock();
  const { ephemeral, audit } = deps.stores;
  const emailKey = `login-email#${email.trim().toLowerCase()}`;
  const ipKey = `login-ip#${meta.ip ?? 'unknown'}`;
  // Check before doing the expensive hash; count only failures against the email.
  const [ipHits, emailFails] = await Promise.all([
    ephemeral.hit(ipKey, LOGIN_LIMITS.windowSec, now),
    ephemeral.peek(emailKey, LOGIN_LIMITS.windowSec, now),
  ]);
  if (ipHits > LOGIN_LIMITS.perIp || emailFails >= LOGIN_LIMITS.perEmail) {
    await audit.append({ id: id(), at: now.toISOString(), action: 'Login', result: 'denied', detail: `Too many attempts for ${email}`, ...(meta.ip ? { ip: meta.ip } : {}) });
    return { ok: false, reason: 'rate_limited' };
  }

  const user = await deps.stores.users.getByEmail(email);
  const valid = await verifyPassword(password, user?.passwordHash ?? (await dummyHash()));
  if (!user || !valid) {
    await ephemeral.hit(emailKey, LOGIN_LIMITS.windowSec, now);
    await audit.append({
      id: id(), at: now.toISOString(), action: 'Login', result: 'failed', detail: user ? 'Wrong password' : `Unknown email ${email.slice(0, 100)}`,
      ...(user ? { userId: user.id, userName: user.name } : {}), ...(meta.ip ? { ip: meta.ip } : {}),
    });
    return { ok: false, reason: 'invalid' };
  }
  if (user.disabledAt) {
    await audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Login', result: 'denied', detail: 'Account disabled', ...(meta.ip ? { ip: meta.ip } : {}) });
    return { ok: false, reason: 'disabled' };
  }

  const raw = token();
  const session: Session = {
    tokenHash: sha256(raw), userId: user.id, csrfToken: token(), createdAt: now.toISOString(), lastUsedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + deps.config.sessionIdleMs).toISOString(),
    ...(meta.ip ? { ip: meta.ip } : {}), ...(meta.userAgent ? { userAgent: meta.userAgent.slice(0, 200) } : {}),
  };
  await ephemeral.putSession(session);
  await audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Login', result: 'ok', ...(meta.ip ? { ip: meta.ip } : {}) });
  return { ok: true, token: raw, session, user };
}

/** Resolves a session cookie to a user. Sliding idle expiry, capped by an absolute maximum. */
export async function authenticate(deps: AuthDeps, rawToken: string | undefined): Promise<{ user: User; session: Session } | null> {
  if (!rawToken || rawToken.length > 100) return null;
  const now = deps.clock();
  const session = await deps.stores.ephemeral.getSession(sha256(rawToken));
  if (!session) return null;
  const absoluteEnd = Date.parse(session.createdAt) + deps.config.sessionMaxMs;
  if (Date.parse(session.expiresAt) <= now.getTime() || absoluteEnd <= now.getTime()) {
    await deps.stores.ephemeral.deleteSession(session.tokenHash);
    return null;
  }
  const user = await deps.stores.users.get(session.userId);
  if (!user || user.disabledAt) return null;
  // Refresh at most every 5 minutes to keep writes low.
  if (now.getTime() - Date.parse(session.lastUsedAt) > 5 * 60_000) {
    const expiresAt = new Date(Math.min(now.getTime() + deps.config.sessionIdleMs, absoluteEnd)).toISOString();
    await deps.stores.ephemeral.touchSession(session.tokenHash, now.toISOString(), expiresAt);
  }
  return { user, session };
}

export async function logout(deps: AuthDeps, session: Session, user: User): Promise<void> {
  await deps.stores.ephemeral.deleteSession(session.tokenHash);
  await deps.stores.audit.append({ id: id(), at: deps.clock().toISOString(), userId: user.id, userName: user.name, action: 'Logout', result: 'ok' });
}

export type ChangePasswordResult = { ok: true } | { ok: false; reason: string };

export async function changePassword(deps: AuthDeps, user: User, session: Session, current: string, next: string): Promise<ChangePasswordResult> {
  const now = deps.clock();
  const tries = await deps.stores.ephemeral.hit(`pwchange#${user.id}`, 15 * 60, now);
  if (tries > 10) return { ok: false, reason: 'Too many attempts. Wait 15 minutes and try again.' };
  if (!(await verifyPassword(current, user.passwordHash))) return { ok: false, reason: 'Your current password is not correct.' };
  if (current === next) return { ok: false, reason: 'Choose a password different from the current one.' };
  const problem = passwordProblem(next, user.email);
  if (problem) return { ok: false, reason: problem };
  await deps.stores.users.setPassword(user.id, await hashPassword(next), false, now.toISOString());
  // Every other session of this user is signed out.
  await deps.stores.ephemeral.deleteUserSessions(user.id, session.tokenHash);
  await deps.stores.audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Password changed', result: 'ok' });
  return { ok: true };
}

export async function issueWsTicket(deps: AuthDeps, user: User, session: Session): Promise<string> {
  const raw = token();
  const expiresAt = new Date(deps.clock().getTime() + 30_000).toISOString();
  await deps.stores.ephemeral.putTicket(sha256(raw), user.id, session.tokenHash, expiresAt);
  return raw;
}

export async function redeemWsTicket(deps: AuthDeps, raw: string | undefined): Promise<User | null> {
  if (!raw || raw.length > 100) return null;
  const t = await deps.stores.ephemeral.consumeTicket(sha256(raw));
  if (!t || Date.parse(t.expiresAt) <= deps.clock().getTime()) return null;
  const session = await deps.stores.ephemeral.getSession(t.sessionHash);
  if (!session) return null;
  const user = await deps.stores.users.get(t.userId);
  return user && !user.disabledAt && !user.mustChangePassword ? user : null;
}
