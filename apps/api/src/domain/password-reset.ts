import { randomBytes } from 'node:crypto';
import type { Config } from '../config.ts';
import type { Channel } from '../notify/notifier.ts';
import type { Stores } from '../store/index.ts';
import { sha256 } from './auth.ts';
import { hashPassword, passwordProblem } from './password.ts';

export interface ResetDeps {
  stores: Stores;
  clock: () => Date;
  email: Channel;
  config: Pick<Config, 'webOrigin'>;
  log?: (msg: string) => void;
}

const rid = () => randomBytes(9).toString('base64url');
export const RESET_LINK_MINUTES = 30;
const LIMITS = { perIp: 10, perEmail: 3, windowSec: 60 * 60 };

/**
 * Forgotten password. The answer to the browser is always the same, so this cannot be used to find
 * out which emails have accounts. The link carries the token after '#', so it never reaches server
 * logs or other sites through the Referer header.
 */
export async function requestReset(deps: ResetDeps, email: string, ip: string | undefined): Promise<void> {
  const now = deps.clock();
  const e = email.trim().toLowerCase().slice(0, 200);
  const [ipHits, emailHits] = await Promise.all([
    deps.stores.ephemeral.hit(`reset-ip#${ip ?? 'unknown'}`, LIMITS.windowSec, now),
    deps.stores.ephemeral.hit(`reset-email#${e}`, LIMITS.windowSec, now),
  ]);
  if (ipHits > LIMITS.perIp || emailHits > LIMITS.perEmail) return;
  const user = await deps.stores.users.getByEmail(e);
  if (!user || user.disabledAt) return;
  if (!deps.email.configured) {
    await deps.stores.audit.append({ id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Password reset requested', result: 'failed', detail: 'Email is not set up' });
    return;
  }
  const raw = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + RESET_LINK_MINUTES * 60_000).toISOString();
  await deps.stores.ephemeral.putResetToken(sha256(raw), user.id, expiresAt);
  const r = await deps.email.send({
    to: [user.email],
    subject: 'Reset your KGP Inovation console password',
    text: [
      `Hello ${user.name},`,
      '',
      'Someone asked to reset the password for your KGP Inovation console account.',
      `Open this link within ${RESET_LINK_MINUTES} minutes to choose a new password. It works once.`,
      '',
      `${deps.config.webOrigin}/reset-password#${raw}`,
      '',
      'If you did not ask for this, ignore this email. Your password stays the same.',
    ].join('\n'),
  });
  if (!r.ok) deps.log?.(`reset email failed: ${r.error}`);
  await deps.stores.audit.append({
    id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Password reset requested',
    result: r.ok ? 'ok' : 'failed', detail: r.ok ? 'Link emailed' : 'Email could not be sent', ...(ip ? { ip } : {}),
  });
}

export type ResetResult = { ok: true } | { ok: false; reason: string };

export async function completeReset(deps: ResetDeps, rawToken: string, newPassword: string): Promise<ResetResult> {
  const now = deps.clock();
  const expired = { ok: false as const, reason: 'This link has expired or was already used. Ask for a new one.' };
  if (!rawToken || rawToken.length > 100) return expired;
  const t = await deps.stores.ephemeral.consumeResetToken(sha256(rawToken));
  if (!t || Date.parse(t.expiresAt) <= now.getTime()) return expired;
  const user = await deps.stores.users.get(t.userId);
  if (!user || user.disabledAt) return expired;
  const problem = passwordProblem(newPassword, user.email);
  if (problem) {
    // Put the link back so the person can try a better password.
    await deps.stores.ephemeral.putResetToken(sha256(rawToken), user.id, t.expiresAt);
    return { ok: false, reason: problem };
  }
  await deps.stores.users.setPassword(user.id, await hashPassword(newPassword), false, now.toISOString());
  await deps.stores.ephemeral.deleteUserSessions(user.id);
  await deps.stores.audit.append({ id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, action: 'Password reset by email link', result: 'ok' });
  return { ok: true };
}
