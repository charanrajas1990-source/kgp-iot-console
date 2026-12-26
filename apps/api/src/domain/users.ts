import { randomBytes } from 'node:crypto';
import { can, ROLES, type OneTimePassword, type Role, type UserDto, type UserInput } from '@kgp/shared';
import type { LiveHubLike } from '../live/push.ts';
import { EmailTakenError, LastAdminError, type User } from '../store/users.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { generateOneTimePassword, hashPassword } from './password.ts';

export interface UserDeps extends DomainDeps {
  hub: Pick<LiveHubLike, 'closeUser'>;
}

const SAFE_TEXT = /^[^\u0000-\u001f\u007f<>]+$/;
const EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
const rid = () => randomBytes(9).toString('base64url');

export function toUserDto(u: User): UserDto {
  return {
    id: u.id, name: u.name, email: u.email, role: u.role, siteIds: u.siteIds, mustChangePassword: u.mustChangePassword,
    disabled: Boolean(u.disabledAt), createdAt: u.createdAt, ...(u.passwordChangedAt ? { passwordChangedAt: u.passwordChangedAt } : {}),
    alertEmails: u.role !== 'Viewer' && (u.alertEmails ?? true),
  };
}

function requireUserAdmin(actor: AuthedUser) {
  // Managing users decides who sees which site, so it needs access to every site.
  if (!can(actor, 'manageUsers') || actor.siteIds !== '*') throw new ForbiddenError('Only an Admin can manage users.');
}

const isActiveAdmin = (u: Pick<User, 'role' | 'disabledAt'>) => u.role === 'Admin' && !u.disabledAt;

async function validate(deps: DomainDeps, input: Omit<UserInput, 'email'> & { email?: string }): Promise<{ siteIds: string[] | '*'; errors: string[] }> {
  const errors: string[] = [];
  const name = input.name?.trim() ?? '';
  if (!name) errors.push('Enter the person\'s name.');
  else if (name.length > 80 || !SAFE_TEXT.test(name)) errors.push('Keep the name to 80 characters, without < or >.');
  if (input.email !== undefined && (!EMAIL.test(input.email.trim()) || input.email.length > 200)) errors.push('Enter a valid email address.');
  if (!ROLES.includes(input.role)) errors.push('Choose a role.');
  // Admins always see every site: an Admin limited to some sites could still create users for others.
  let siteIds: string[] | '*' = input.role === 'Admin' ? '*' : input.siteIds;
  if (siteIds !== '*') {
    const known = new Set((await deps.stores.sites.list()).map((s) => s.id));
    siteIds = [...new Set(siteIds)];
    if (siteIds.length === 0) errors.push('Choose at least one site, or all sites.');
    if (siteIds.some((s) => !known.has(s))) errors.push('One of the chosen sites does not exist any more. Reload the page.');
  }
  return { siteIds, errors };
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, target: User, detail?: string, result: 'ok' | 'denied' = 'ok') {
  return deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result,
    detail: `${target.name} <${target.email}>${detail ? `: ${detail}` : ''}`.slice(0, 500),
  });
}

/** Signs the user out everywhere and closes their live connections, so new rights apply at once. */
async function signOutEverywhere(deps: UserDeps, userId: string) {
  await deps.stores.ephemeral.deleteUserSessions(userId);
  await deps.hub.closeUser(userId);
}

export async function listUsers(deps: DomainDeps, actor: AuthedUser): Promise<UserDto[]> {
  requireUserAdmin(actor);
  return (await deps.stores.users.list()).map(toUserDto)
    .sort((a, b) => Number(a.disabled) - Number(b.disabled) || a.name.localeCompare(b.name));
}

export async function createUser(deps: UserDeps, actor: AuthedUser, input: UserInput): Promise<OneTimePassword> {
  requireUserAdmin(actor);
  const { siteIds, errors } = await validate(deps, input);
  if (errors.length) throw new InputError(errors);
  const oneTimePassword = generateOneTimePassword();
  const user: User = {
    id: `usr_${randomBytes(9).toString('base64url')}`, email: input.email.trim().toLowerCase(), name: input.name.trim(), role: input.role,
    siteIds, passwordHash: await hashPassword(oneTimePassword), mustChangePassword: true, createdAt: deps.clock().toISOString(),
    ...(input.alertEmails === false ? { alertEmails: false } : {}),
  };
  try {
    await deps.stores.users.create(user);
  } catch (err) {
    if (err instanceof EmailTakenError) throw new InputError(['A user with this email already exists.']);
    throw err;
  }
  await audit(deps, actor, 'User added', user, `role ${user.role}`);
  return { user: toUserDto(user), oneTimePassword };
}

async function loadTarget(deps: DomainDeps, id: string): Promise<User> {
  const u = await deps.stores.users.get(id);
  if (!u) throw new NotFoundError('This user does not exist.');
  return u;
}

/**
 * Changes name, role and sites. Removing Admin from the last active Admin is refused by the
 * database counter. Role or site changes sign the user out so the new rights apply immediately.
 */
export async function updateUser(deps: UserDeps, actor: AuthedUser, id: string, input: { name: string; role: Role; siteIds: string[] | '*'; alertEmails?: boolean }): Promise<UserDto> {
  requireUserAdmin(actor);
  const prev = await loadTarget(deps, id);
  const { siteIds, errors } = await validate(deps, input);
  if (errors.length) throw new InputError(errors);
  if (id === actor.id && input.role !== prev.role) throw new ConflictError('You cannot change your own role. Ask another Admin.');
  const next: User = { ...prev, name: input.name.trim(), role: input.role, siteIds, ...(input.alertEmails !== undefined ? { alertEmails: input.alertEmails } : {}) };
  const losesAdmin = isActiveAdmin(prev) && !isActiveAdmin(next);
  const gainsAdmin = !isActiveAdmin(prev) && isActiveAdmin(next);
  if (losesAdmin) {
    try { await deps.stores.users.removeAdmin(); } catch (err) {
      if (err instanceof LastAdminError) { await audit(deps, actor, 'User edited', prev, 'refused: last Admin', 'denied'); throw new ConflictError(err.message); }
      throw err;
    }
  }
  try {
    await deps.stores.users.update(next);
  } catch (err) {
    if (losesAdmin) await deps.stores.users.addAdmin();
    throw err;
  }
  if (gainsAdmin) await deps.stores.users.addAdmin();
  const rightsChanged = prev.role !== next.role || JSON.stringify(prev.siteIds) !== JSON.stringify(next.siteIds);
  if (rightsChanged) await signOutEverywhere(deps, id);
  const changes = [prev.name !== next.name && 'name', prev.role !== next.role && `role ${prev.role} → ${next.role}`, JSON.stringify(prev.siteIds) !== JSON.stringify(next.siteIds) && 'sites', (prev.alertEmails ?? true) !== (next.alertEmails ?? true) && `alert emails ${next.alertEmails === false ? 'off' : 'on'}`].filter(Boolean);
  await audit(deps, actor, 'User edited', next, changes.length ? changes.join(', ') : 'no changes');
  return toUserDto(next);
}

export async function setUserDisabled(deps: UserDeps, actor: AuthedUser, id: string, disabled: boolean): Promise<UserDto> {
  requireUserAdmin(actor);
  const prev = await loadTarget(deps, id);
  if (id === actor.id && disabled) throw new ConflictError('You cannot turn off your own account.');
  if (Boolean(prev.disabledAt) === disabled) return toUserDto(prev);
  const { disabledAt: _d, ...rest } = prev;
  const next: User = disabled ? { ...rest, disabledAt: deps.clock().toISOString() } : rest;
  const losesAdmin = isActiveAdmin(prev) && !isActiveAdmin(next);
  if (losesAdmin) {
    try { await deps.stores.users.removeAdmin(); } catch (err) {
      if (err instanceof LastAdminError) { await audit(deps, actor, 'User turned off', prev, 'refused: last Admin', 'denied'); throw new ConflictError(err.message); }
      throw err;
    }
  }
  try {
    await deps.stores.users.update(next);
  } catch (err) {
    if (losesAdmin) await deps.stores.users.addAdmin();
    throw err;
  }
  if (!disabled && isActiveAdmin(next)) await deps.stores.users.addAdmin();
  if (disabled) await signOutEverywhere(deps, id);
  await audit(deps, actor, disabled ? 'User turned off' : 'User turned on', next);
  return toUserDto(next);
}

/** Issues a new one-time password (shown once) and signs the user out everywhere. */
export async function resetPassword(deps: UserDeps, actor: AuthedUser, id: string): Promise<OneTimePassword> {
  requireUserAdmin(actor);
  const u = await loadTarget(deps, id);
  if (id === actor.id) throw new ConflictError('To change your own password, use "Change password".');
  const oneTimePassword = generateOneTimePassword();
  await deps.stores.users.setPassword(id, await hashPassword(oneTimePassword), true, deps.clock().toISOString());
  await signOutEverywhere(deps, id);
  await audit(deps, actor, 'Password reset', u);
  return { user: toUserDto({ ...u, mustChangePassword: true, passwordChangedAt: deps.clock().toISOString() }), oneTimePassword };
}
