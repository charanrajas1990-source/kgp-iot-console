import { randomBytes } from 'node:crypto';
import { can, ROLES, sameVendor, type Confirmation, type OneTimePassword, type Role, type UserDto, type UserFormOptions, type UserInput } from '@kgp/shared';
import type { LiveHubLike } from '../live/push.ts';
import { EmailTakenError, LastAdminError, type User } from '../store/users.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { confirmed } from './confirm.ts';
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
    id: u.id, name: u.name, email: u.email, ...(u.phone ? { phone: u.phone } : {}), role: u.role, siteIds: u.siteIds,
    deviceIds: u.deviceIds ?? [], ...(u.vendor ? { vendor: u.vendor } : {}), mustChangePassword: u.mustChangePassword,
    disabled: Boolean(u.disabledAt), createdAt: u.createdAt, ...(u.passwordChangedAt ? { passwordChangedAt: u.passwordChangedAt } : {}),
    ...(u.lastSignInAt ? { lastSignInAt: u.lastSignInAt } : {}), twoStep: Boolean(u.totpSecret),
    alertEmails: u.role !== 'Viewer' && (u.alertEmails ?? true),
  };
}

/**
 * Who may manage users: an Admin with every location, or a Vendor within its own company (scope 7.1).
 * Managing users decides who reaches which devices, so a limited Admin may not.
 */
function requireUserManager(actor: AuthedUser) {
  if (!can(actor, 'manageUsers')) throw new ForbiddenError('Your role cannot manage users.');
  if (actor.role === 'Admin' && actor.siteIds !== '*') throw new ForbiddenError('Only an Admin with every location can manage users.');
  if (actor.role === 'Vendor' && !actor.vendor) throw new ForbiddenError('Your account has no vendor company. Ask an Admin.');
}

/** A Vendor manages only Vendors and Workers of its own company; an Admin manages everyone. */
export function mayManage(actor: AuthedUser, target: Pick<User, 'role' | 'vendor'>): boolean {
  if (actor.role === 'Admin') return actor.siteIds === '*';
  if (actor.role === 'Vendor') return (target.role === 'Vendor' || target.role === 'Operator') && sameVendor(actor.vendor, target.vendor);
  return false;
}

const isActiveAdmin = (u: Pick<User, 'role' | 'disabledAt'>) => u.role === 'Admin' && !u.disabledAt;
const PHONE = /^\+?[0-9][0-9 -]{6,18}[0-9]$/;

interface Checked { siteIds: string[] | '*'; deviceIds: string[]; vendor?: string; phone?: string; errors: string[] }

async function validate(deps: DomainDeps, actor: AuthedUser, input: Omit<UserInput, 'email'> & { email?: string }): Promise<Checked> {
  const errors: string[] = [];
  const name = input.name?.trim() ?? '';
  if (!name) errors.push('Enter the person\'s name.');
  else if (name.length > 80 || !SAFE_TEXT.test(name)) errors.push('Keep the name to 80 characters, without < or >.');
  if (input.email !== undefined && (!EMAIL.test(input.email.trim()) || input.email.length > 200)) errors.push('Enter a valid email address.');
  const phone = input.phone?.trim() || undefined;
  if (phone && !PHONE.test(phone)) errors.push('Enter the phone number with digits only, for example +91 98765 43210.');
  if (!ROLES.includes(input.role)) errors.push('Choose a role.');
  if (actor.role === 'Vendor' && input.role !== 'Vendor' && input.role !== 'Operator') errors.push('A Vendor can add only another Vendor (co-owner) or a Worker.');

  // Vendor company: fixed to the Vendor's own; an Admin types or picks it. Only Vendors and Workers have one.
  let vendor: string | undefined;
  if (input.role === 'Vendor' || input.role === 'Operator') {
    vendor = actor.role === 'Vendor' ? actor.vendor : input.vendor?.trim() || undefined;
    if (vendor && (vendor.length > 80 || !SAFE_TEXT.test(vendor))) errors.push('Keep the vendor company to 80 characters, without < or >.');
  }
  if (input.role === 'Vendor' && !vendor) errors.push('Enter the vendor company.');

  const allDevices = (await Promise.all((await deps.stores.sites.list()).map((s) => deps.stores.devices.listBySite(s.id)))).flat().map((d) => d.device).filter((d) => !d.archivedAt);
  const knownSites = new Set((await deps.stores.sites.list()).map((s) => s.id));
  // Admins reach every location; a Vendor reaches its company's devices, not locations.
  let siteIds: string[] | '*' = input.role === 'Admin' ? '*' : input.role === 'Vendor' ? [] : input.siteIds;
  let deviceIds = input.role === 'Admin' || input.role === 'Vendor' ? [] : [...new Set(input.deviceIds ?? [])];
  if (siteIds !== '*') {
    siteIds = [...new Set(siteIds)];
    if (siteIds.some((s) => !knownSites.has(s))) errors.push('One of the chosen locations does not exist any more. Reload the page.');
  } else if (actor.role === 'Vendor' || vendor) {
    // A Worker under a vendor company is limited to that company's devices anyway, but never "all locations".
    if (actor.role === 'Vendor') errors.push('Choose the locations or devices this Worker looks after.');
  }
  const byId = new Map(allDevices.map((d) => [d.id, d]));
  if (deviceIds.some((d) => !byId.has(d))) errors.push('One of the chosen devices does not exist any more. Reload the page.');
  if (vendor) {
    if (deviceIds.some((d) => byId.has(d) && !sameVendor(byId.get(d)!.vendor, vendor))) errors.push(`Choose only devices of ${vendor}.`);
    if (Array.isArray(siteIds) && siteIds.some((s) => !allDevices.some((d) => d.siteId === s && sameVendor(d.vendor, vendor)))) errors.push(`Choose only locations where ${vendor} has devices.`);
  }
  if ((input.role === 'Operator' || input.role === 'Viewer') && Array.isArray(siteIds) && siteIds.length === 0 && deviceIds.length === 0) {
    errors.push('Choose at least one location or device, or all locations.');
  }
  deviceIds = deviceIds.filter((d) => byId.has(d));
  return { siteIds, deviceIds, ...(vendor ? { vendor } : {}), ...(phone ? { phone } : {}), errors };
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, target: User, detail?: string, result: 'ok' | 'denied' = 'ok', reason?: string) {
  return deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result,
    detail: `${target.name} <${target.email}>${detail ? `: ${detail}` : ''}`.slice(0, 500), ...(reason ? { reason } : {}),
  });
}

/** Signs the user out everywhere and closes their live connections, so new rights apply at once. */
async function signOutEverywhere(deps: UserDeps, userId: string) {
  await deps.stores.ephemeral.deleteUserSessions(userId);
  await deps.hub.closeUser(userId);
}

export async function listUsers(deps: DomainDeps, actor: AuthedUser): Promise<UserDto[]> {
  requireUserManager(actor);
  return (await deps.stores.users.list()).filter((u) => u.id === actor.id || mayManage(actor, u)).map(toUserDto)
    .sort((a, b) => Number(a.disabled) - Number(b.disabled) || a.name.localeCompare(b.name));
}

export async function createUser(deps: UserDeps, actor: AuthedUser, input: UserInput, c?: Confirmation): Promise<OneTimePassword> {
  requireUserManager(actor);
  const { siteIds, deviceIds, vendor, phone, errors } = await validate(deps, actor, input);
  if (await deps.stores.users.getByEmail(input.email.trim().toLowerCase())) errors.push('A user with this email already exists.');
  if (errors.length) throw new InputError(errors);
  const reason = c ? await confirmed(deps, actor.id, c, { action: 'User added' }) : undefined;
  const oneTimePassword = generateOneTimePassword();
  const user: User = {
    id: `usr_${randomBytes(9).toString('base64url')}`, email: input.email.trim().toLowerCase(), name: input.name.trim(), role: input.role,
    siteIds, ...(deviceIds.length ? { deviceIds } : {}), ...(vendor ? { vendor } : {}), ...(phone ? { phone } : {}), createdBy: actor.id,
    passwordHash: await hashPassword(oneTimePassword), mustChangePassword: true, createdAt: deps.clock().toISOString(),
    ...(input.alertEmails === false ? { alertEmails: false } : {}),
  };
  try {
    await deps.stores.users.create(user);
  } catch (err) {
    if (err instanceof EmailTakenError) throw new InputError(['A user with this email already exists.']);
    throw err;
  }
  await audit(deps, actor, 'User added', user, `role ${user.role}${vendor ? `, ${vendor}` : ''}`, 'ok', reason);
  return { user: toUserDto(user), oneTimePassword };
}

async function loadTarget(deps: DomainDeps, actor: AuthedUser, id: string): Promise<User> {
  const u = await deps.stores.users.get(id);
  if (!u || !mayManage(actor, u)) throw new NotFoundError('This user does not exist, or you cannot manage them.');
  return u;
}

/**
 * Changes name, role and sites. Removing Admin from the last active Admin is refused by the
 * database counter. Role or site changes sign the user out so the new rights apply immediately.
 */
export async function updateUser(deps: UserDeps, actor: AuthedUser, id: string, input: Omit<UserInput, 'email'>, c?: Confirmation, roleNeedsApproval = false): Promise<UserDto> {
  requireUserManager(actor);
  const prev = await loadTarget(deps, actor, id);
  const { siteIds, deviceIds, vendor, phone, errors } = await validate(deps, actor, input);
  if (errors.length) throw new InputError(errors);
  if (id === actor.id && input.role !== prev.role) throw new ConflictError('You cannot change your own role. Ask another Admin.');
  const roleChanges = input.role !== prev.role;
  if (roleChanges && !c && roleNeedsApproval) throw new ConflictError('This person’s role has just changed. Reload the page and try again.');
  if (roleChanges && isActiveAdmin(prev) && (await deps.stores.users.list()).filter(isActiveAdmin).length < 2) throw new ConflictError(new LastAdminError().message);
  const reason = roleChanges && c ? await confirmed(deps, actor.id, c, { action: 'User edited' }) : undefined;
  const { vendor: _v, phone: _p, deviceIds: _d, ...base } = prev;
  const next: User = {
    ...base, name: input.name.trim(), role: input.role, siteIds, ...(deviceIds.length ? { deviceIds } : {}), ...(vendor ? { vendor } : {}), ...(phone ? { phone } : {}),
    ...(input.alertEmails !== undefined ? { alertEmails: input.alertEmails } : {}),
  };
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
  const same = (a: unknown, b: unknown) => JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
  const rightsChanged = prev.role !== next.role || !same(prev.siteIds, next.siteIds) || !same(prev.deviceIds, next.deviceIds) || (prev.vendor ?? '') !== (next.vendor ?? '');
  if (rightsChanged && id !== actor.id) await signOutEverywhere(deps, id);
  const changes = [prev.name !== next.name && 'name', prev.role !== next.role && `role ${prev.role} → ${next.role}`, !same(prev.siteIds, next.siteIds) && 'locations',
    !same(prev.deviceIds, next.deviceIds) && 'devices', (prev.vendor ?? '') !== (next.vendor ?? '') && `vendor ${next.vendor ?? 'none'}`, (prev.phone ?? '') !== (next.phone ?? '') && 'phone', (prev.alertEmails ?? true) !== (next.alertEmails ?? true) && `alert emails ${next.alertEmails === false ? 'off' : 'on'}`].filter(Boolean);
  await audit(deps, actor, 'User edited', next, changes.length ? changes.join(', ') : 'no changes', 'ok', reason);
  return toUserDto(next);
}

export async function setUserDisabled(deps: UserDeps, actor: AuthedUser, id: string, disabled: boolean): Promise<UserDto> {
  requireUserManager(actor);
  const prev = await loadTarget(deps, actor, id);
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

/** Clears a user's authenticator app, for example after a lost phone. They set it up again at next sign-in. */
export async function resetTwoStep(deps: UserDeps, actor: AuthedUser, id: string): Promise<UserDto> {
  requireUserManager(actor);
  const u = await loadTarget(deps, actor, id);
  if (id === actor.id) throw new ConflictError('To change your own second step, use My profile.');
  await deps.stores.users.setTotp(id, null);
  await signOutEverywhere(deps, id);
  await audit(deps, actor, 'Second step reset', u);
  const { totpSecret: _t, ...rest } = u;
  return toUserDto(rest);
}

/** Issues a new one-time password (shown once) and signs the user out everywhere. */
export async function resetPassword(deps: UserDeps, actor: AuthedUser, id: string): Promise<OneTimePassword> {
  requireUserManager(actor);
  const u = await loadTarget(deps, actor, id);
  if (id === actor.id) throw new ConflictError('To change your own password, use "Change password".');
  const oneTimePassword = generateOneTimePassword();
  await deps.stores.users.setPassword(id, await hashPassword(oneTimePassword), true, deps.clock().toISOString());
  await signOutEverywhere(deps, id);
  await audit(deps, actor, 'Password reset', u);
  return { user: toUserDto({ ...u, mustChangePassword: true, passwordChangedAt: deps.clock().toISOString() }), oneTimePassword };
}

/** What the "Add user" form offers: roles this person may give, vendor companies, locations and devices. */
export async function userFormOptions(deps: DomainDeps, actor: AuthedUser): Promise<UserFormOptions> {
  requireUserManager(actor);
  const sites = (await deps.stores.sites.list()).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const names = new Map(sites.map((s) => [s.id, s.name]));
  const all = (await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)))).flat().map((d) => d.device).filter((d) => !d.archivedAt);
  const mine = actor.role === 'Vendor' ? all.filter((d) => sameVendor(d.vendor, actor.vendor)) : all;
  const vendorNames = new Map<string, string>();
  for (const v of [...all.map((d) => d.vendor), ...(await deps.stores.users.list()).map((u) => u.vendor)]) if (v?.trim()) vendorNames.set(v.trim().toLowerCase(), v.trim());
  const siteSet = new Set(mine.map((d) => d.siteId));
  return {
    roles: actor.role === 'Vendor' ? ['Vendor', 'Operator'] : [...ROLES],
    ...(actor.role === 'Vendor' && actor.vendor ? { fixedVendor: actor.vendor } : {}),
    vendors: actor.role === 'Vendor' ? (actor.vendor ? [actor.vendor] : []) : [...vendorNames.values()].sort((a, b) => a.localeCompare(b)),
    sites: sites.filter((s) => actor.role !== 'Vendor' || siteSet.has(s.id)).map((s) => ({ id: s.id, name: s.name })),
    devices: mine.map((d) => ({ id: d.id, name: d.name, siteName: names.get(d.siteId) ?? '', ...(d.vendor ? { vendor: d.vendor } : {}) }))
      .sort((a, b) => a.siteName.localeCompare(b.siteName) || a.name.localeCompare(b.name)),
  };
}
