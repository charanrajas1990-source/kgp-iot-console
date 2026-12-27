/**
 * The password-and-reason step in front of every change that matters (scope 1.2, 1.6, 1.7, 1.8).
 * Wrong passwords are counted per user; five in 15 minutes stop further tries for a while.
 */
import { randomBytes } from 'node:crypto';
import type { Confirmation } from '@kgp/shared';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { ForbiddenError, InputError, TooManyError } from './errors.ts';
import { verifyPassword } from './password.ts';

const PASSWORD_LIMIT = { tries: 5, windowSec: 15 * 60 };
const rid = () => randomBytes(9).toString('base64url');

export function cleanReason(reason: string | undefined): string {
  const r = (reason ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (r.length < 3) throw new InputError(['Write a short reason (at least 3 characters).']);
  if (r.length > 200) throw new InputError(['Keep the reason to 200 characters or fewer.']);
  return r;
}

export async function checkPassword(
  deps: { stores: Stores; clock: () => Date }, user: User, password: string | undefined,
  audit: { action: string; deviceId?: string; deviceName?: string; reason: string }, nothingDone = 'Nothing was sent.',
): Promise<void> {
  const now = deps.clock();
  const key = `cmdpw#${user.id}`;
  if ((await deps.stores.ephemeral.peek(key, PASSWORD_LIMIT.windowSec, now)) >= PASSWORD_LIMIT.tries) {
    throw new TooManyError('Too many wrong passwords. Wait 15 minutes, then try again.');
  }
  if (!password || !(await verifyPassword(password, user.passwordHash))) {
    await deps.stores.ephemeral.hit(key, PASSWORD_LIMIT.windowSec, now);
    await deps.stores.audit.append({
      id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, action: audit.action, result: 'denied',
      reason: audit.reason, detail: 'Wrong password', ...(audit.deviceId ? { deviceId: audit.deviceId, deviceName: audit.deviceName! } : {}),
    });
    throw new ForbiddenError(`Your password is not correct. ${nothingDone}`);
  }
}

/** Thrown at the password step of a request for approval: everything before it was in order. */
export class ApprovalNeeded extends Error { constructor(readonly reason: string) { super('Approval needed'); } }
/** A person's password and reason for a request: checked, but the action stops there. */
export class AskApproval implements Confirmation { constructor(readonly password: string, readonly reason: string) {} }
/** Made only by the server, when an approver has agreed: no password is asked again. */
export class ApprovedConfirmation implements Confirmation { readonly password = ''; constructor(readonly reason: string) {} }

/** The one confirmation step: reason and password, or the approval that stands for them. Returns the reason. */
export async function confirmed(
  deps: { stores: Stores; clock: () => Date }, userId: string, c: Confirmation | undefined,
  audit: { action: string; deviceId?: string; deviceName?: string }, nothingDone = 'Nothing was changed.',
): Promise<string> {
  if (c instanceof ApprovedConfirmation) return c.reason;
  const reason = cleanReason(c?.reason);
  await checkPassword(deps, await confirmingUser(deps.stores, userId), c?.password, { ...audit, reason }, nothingDone);
  if (c instanceof AskApproval) throw new ApprovalNeeded(reason);
  return reason;
}

/** Loads the signed-in person's record (with the password hash) for a confirmation. */
export async function confirmingUser(stores: Stores, id: string): Promise<User> {
  const u = await stores.users.get(id);
  if (!u || u.disabledAt) throw new ForbiddenError('Your account is not active.');
  return u;
}
