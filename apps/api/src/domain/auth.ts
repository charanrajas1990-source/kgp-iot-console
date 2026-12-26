import { createHash, randomBytes } from 'node:crypto';
import type { Principal } from '@kgp/shared';
import type { Config } from '../config.ts';
import type { Session } from '../store/ephemeral.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { dummyHash, hashPassword, passwordProblem, verifyPassword } from './password.ts';
import { newTotpSecret, otpauthUri, verifyTotp } from './totp.ts';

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
  ...(u.deviceIds?.length ? { deviceIds: u.deviceIds } : {}), ...(u.vendor ? { vendor: u.vendor } : {}),
});

export const LOGIN_LIMITS = { perIp: 20, perEmail: 5, windowSec: 15 * 60 };

export type LoginResult =
  | { ok: true; token: string; session: Session; user: User }
  | { ok: false; reason: 'second_step'; challenge: string }
  | { ok: false; reason: 'invalid' | 'rate_limited' | 'disabled' };

type Meta = { ip?: string; userAgent?: string };

async function startSession(deps: AuthDeps, user: User, meta: Meta, now: Date, detail?: string): Promise<LoginResult> {
  const { raw, session } = await deps.stores.ephemeral.createSession({
    userId: user.id, csrfToken: token(), createdAt: now.toISOString(), lastUsedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + deps.config.sessionIdleMs).toISOString(),
    ...(meta.ip ? { ip: meta.ip } : {}), ...(meta.userAgent ? { userAgent: meta.userAgent.slice(0, 200) } : {}),
  });
  await deps.stores.audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Login', result: 'ok', ...(detail ? { detail } : {}), ...(meta.ip ? { ip: meta.ip } : {}) });
  await deps.stores.users.touchSignIn(user.id, now.toISOString());
  return { ok: true, token: raw, session, user };
}

const CHALLENGE_MS = 5 * 60_000;

/**
 * Second sign-in step (scope USR-09): the code from the person's authenticator app. The challenge
 * from the first step lasts 5 minutes; wrong codes count against the same limit as wrong passwords,
 * and a code cannot be used twice.
 */
export async function completeSecondStep(deps: AuthDeps, challenge: string, code: string, meta: Meta): Promise<LoginResult> {
  const now = deps.clock();
  if (!challenge || challenge.length > 100) return { ok: false, reason: 'invalid' };
  const key = `mfa#${sha256(challenge)}`;
  const c = await deps.stores.ephemeral.getTemp<{ userId: string }>(key, now);
  if (!c) return { ok: false, reason: 'invalid' };
  const user = await deps.stores.users.get(c.userId);
  if (!user || user.disabledAt || !user.totpSecret) return { ok: false, reason: 'invalid' };
  const emailKey = `login-email#${user.email}`;
  if ((await deps.stores.ephemeral.peek(emailKey, LOGIN_LIMITS.windowSec, now)) >= LOGIN_LIMITS.perEmail) {
    await deps.stores.ephemeral.deleteTemp(key);
    return { ok: false, reason: 'rate_limited' };
  }
  const last = await deps.stores.ephemeral.getTemp<{ step: number }>(`totpstep#${user.id}`, now);
  const step = verifyTotp(user.totpSecret, code, now, last?.step);
  if (step === null) {
    await deps.stores.ephemeral.hit(emailKey, LOGIN_LIMITS.windowSec, now);
    await deps.stores.audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Login', result: 'failed', detail: 'Wrong second-step code', ...(meta.ip ? { ip: meta.ip } : {}) });
    return { ok: false, reason: 'invalid' };
  }
  await deps.stores.ephemeral.putTemp(`totpstep#${user.id}`, { step }, new Date(now.getTime() + 120_000).toISOString());
  await deps.stores.ephemeral.deleteTemp(key);
  return startSession(deps, user, meta, now, 'With second step');
}

export async function login(deps: AuthDeps, email: string, password: string, meta: Meta): Promise<LoginResult> {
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

  if (user.totpSecret) {
    const challenge = token();
    await ephemeral.putTemp(`mfa#${sha256(challenge)}`, { userId: user.id }, new Date(now.getTime() + CHALLENGE_MS).toISOString());
    return { ok: false, reason: 'second_step', challenge };
  }
  return startSession(deps, user, meta, now);
}

// ---------------------------------------------------------------- authenticator setup and sessions

/** Starts setting up the authenticator app: a new secret, kept for 10 minutes until confirmed. */
export async function startTwoStepSetup(deps: AuthDeps, user: User): Promise<{ secret: string; uri: string }> {
  const secret = newTotpSecret();
  await deps.stores.ephemeral.putTemp(`totpsetup#${user.id}`, { secret }, new Date(deps.clock().getTime() + 10 * 60_000).toISOString());
  return { secret, uri: otpauthUri(secret, user.email) };
}

/** Saves the secret once the person proves their app shows the right code. */
export async function confirmTwoStepSetup(deps: AuthDeps, user: User, code: string): Promise<boolean> {
  const now = deps.clock();
  if ((await deps.stores.ephemeral.hit(`totpsetup-try#${user.id}`, 15 * 60, now)) > 10) return false;
  const p = await deps.stores.ephemeral.getTemp<{ secret: string }>(`totpsetup#${user.id}`, now);
  if (!p) return false;
  const step = verifyTotp(p.secret, code, now);
  if (step === null) return false;
  await deps.stores.users.setTotp(user.id, p.secret);
  await deps.stores.ephemeral.deleteTemp(`totpsetup#${user.id}`);
  await deps.stores.ephemeral.putTemp(`totpstep#${user.id}`, { step }, new Date(now.getTime() + 120_000).toISOString());
  await deps.stores.audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Second step turned on', result: 'ok' });
  return true;
}

/** Turns the second step off with the person's password. Refused while an Admin makes it compulsory. */
export async function removeTwoStep(deps: AuthDeps, user: User, password: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const now = deps.clock();
  if ((await deps.stores.ephemeral.hit(`pwchange#${user.id}`, 15 * 60, now)) > 10) return { ok: false, reason: 'Too many attempts. Wait 15 minutes and try again.' };
  if ((await deps.stores.settings.get()).requireTwoStep) return { ok: false, reason: 'An Admin has made the second step compulsory for everyone.' };
  if (!(await verifyPassword(password, user.passwordHash))) return { ok: false, reason: 'Your password is not correct.' };
  await deps.stores.users.setTotp(user.id, null);
  await deps.stores.audit.append({ id: id(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Second step turned off', result: 'ok' });
  return { ok: true };
}

/** Signs this person out everywhere except this browser (scope USR-10). */
export async function signOutOthers(deps: AuthDeps, user: User, session: Session): Promise<number> {
  const n = await deps.stores.ephemeral.deleteUserSessions(user.id, session.tokenHash);
  await deps.stores.audit.append({ id: id(), at: deps.clock().toISOString(), userId: user.id, userName: user.name, action: 'Signed out of other devices', result: 'ok', detail: `${n} session(s)` });
  return n;
}

/** Resolves a session cookie to a user. Sliding idle expiry, capped by an absolute maximum. */
export async function authenticate(deps: AuthDeps, rawToken: string | undefined): Promise<{ user: User; session: Session } | null> {
  if (!rawToken || rawToken.length > 600) return null;
  const now = deps.clock();
  const session = await deps.stores.ephemeral.sessionForToken(rawToken);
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
