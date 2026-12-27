import { randomBytes } from 'node:crypto';
import { can, slugFromName, type SiteAdmin } from '@kgp/shared';
import { NameTakenError, type Site } from '../store/devices.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';

const SAFE_TEXT = /^[^\u0000-\u001f\u007f<>]+$/;
const rid = () => randomBytes(9).toString('base64url');

/** Sites (locations) are managed by Admins who can see every site, because a site decides who sees what. */
function requireSiteAdmin(actor: AuthedUser) {
  if (!can(actor, 'manageSettings') || actor.siteIds !== '*') throw new ForbiddenError('Only an Admin with access to all sites can change sites.');
}

function problems(name: string, order: number): string[] {
  const e: string[] = [];
  const n = name.trim();
  if (!n) e.push('Enter a site name.');
  else if (n.length > 60) e.push('Keep the site name to 60 characters or fewer.');
  else if (!SAFE_TEXT.test(n)) e.push('The site name cannot contain < or > or control characters.');
  if (!Number.isInteger(order) || order < 0 || order > 9999) e.push('The position must be a whole number from 0 to 9999.');
  return e;
}

export async function listSitesAdmin(deps: DomainDeps, actor: AuthedUser): Promise<SiteAdmin[]> {
  if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can manage sites.');
  const sites = (await deps.stores.sites.list()).filter((s) => can(actor, 'view', s.id));
  const counts = await Promise.all(sites.map((s) => deps.stores.devices.countBySite(s.id)));
  return sites
    .map((s, i) => ({
      id: s.id, name: s.name, order: s.order, createdAt: s.createdAt, deviceCount: counts[i]!,
      ...(s.billingName ? { billingName: s.billingName } : {}), ...(s.billingAddress ? { billingAddress: s.billingAddress } : {}),
      ...(s.lat !== undefined ? { lat: s.lat, lng: s.lng } : {}),
    }))
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, detail: string) {
  return deps.stores.audit.append({ id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result: 'ok', detail });
}

export type Position = { lat: number; lng: number } | null;

function positionProblems(p: Position | undefined): string[] {
  if (!p) return [];
  return Number.isFinite(p.lat) && p.lat >= -90 && p.lat <= 90 && Number.isFinite(p.lng) && p.lng >= -180 && p.lng <= 180
    ? [] : ['Latitude must be from -90 to 90 and longitude from -180 to 180.'];
}

export async function createSite(deps: DomainDeps, actor: AuthedUser, name: string, order?: number, position?: Position): Promise<SiteAdmin> {
  requireSiteAdmin(actor);
  const existing = await deps.stores.sites.list();
  const pos = order ?? (existing.reduce((m, s) => Math.max(m, s.order), 0) + 1);
  const e = [...problems(name, pos), ...positionProblems(position)];
  if (e.length) throw new InputError(e);
  const site: Site = { id: `site_${slugFromName(name).replace(/-/g, '_').slice(0, 30)}_${randomBytes(3).toString('hex')}`, name: name.trim(), order: pos, createdAt: deps.clock().toISOString(), ...(position ?? {}) };
  try {
    await deps.stores.sites.create(site);
  } catch (err) {
    if (err instanceof NameTakenError) throw new InputError([err.message]);
    throw err;
  }
  await audit(deps, actor, 'Site added', site.name);
  return { ...site, deviceCount: 0 };
}

export async function updateSite(
  deps: DomainDeps, actor: AuthedUser, id: string, name: string, order: number, billing?: { name: string; address: string }, position?: Position,
): Promise<SiteAdmin> {
  requireSiteAdmin(actor);
  const prev = await deps.stores.sites.get(id);
  if (!prev) throw new NotFoundError('This site does not exist.');
  const e = [...problems(name, order), ...positionProblems(position)];
  if (billing) {
    const multiline = /^[^\u0000-\u0009\u000b-\u001f\u007f<>]*$/;
    if (billing.name.trim().length > 120 || !multiline.test(billing.name) || billing.name.includes('\n')) e.push('Keep the bill-to name to 120 characters, on one line, without < or >.');
    if (billing.address.trim().length > 400 || !multiline.test(billing.address)) e.push('Keep the billing address to 400 characters, without < or >.');
  }
  if (e.length) throw new InputError(e);
  const { billingName: _n, billingAddress: _a, ...base } = prev;
  let next: Site = billing
    ? { ...base, name: name.trim(), order, ...(billing.name.trim() ? { billingName: billing.name.trim() } : {}), ...(billing.address.trim() ? { billingAddress: billing.address.trim() } : {}) }
    : { ...prev, name: name.trim(), order };
  // undefined keeps the position; null removes it.
  if (position !== undefined) {
    const { lat: _la, lng: _ln, ...rest } = next;
    next = position ? { ...rest, ...position } : rest;
  }
  try {
    await deps.stores.sites.update(prev, next);
  } catch (err) {
    if (err instanceof NameTakenError) throw new InputError([err.message]);
    throw err;
  }
  const billingChanged = billing && (prev.billingName !== next.billingName || prev.billingAddress !== next.billingAddress);
  await audit(deps, actor, 'Site edited', `${prev.name === next.name ? `${next.name}: position ${order}` : `${prev.name} renamed to ${next.name}`}${billingChanged ? '; billing details changed' : ''}`);
  return { ...next, deviceCount: await deps.stores.devices.countBySite(id) };
}

/** Only an empty site can be removed; archived devices still count, because they keep history. */
export async function deleteSite(deps: DomainDeps, actor: AuthedUser, id: string): Promise<void> {
  requireSiteAdmin(actor);
  const site = await deps.stores.sites.get(id);
  if (!site) throw new NotFoundError('This site does not exist.');
  const n = await deps.stores.devices.countBySite(id);
  if (n > 0) throw new ConflictError(`${site.name} still has ${n} device${n === 1 ? '' : 's'} (archived ones included). Move them to another site first.`);
  const users = await deps.stores.users.list();
  const holders = users.filter((u) => Array.isArray(u.siteIds) && u.siteIds.includes(id));
  if (holders.length) throw new ConflictError(`${holders.length} user${holders.length === 1 ? ' has' : 's have'} access to ${site.name}. Change their sites first.`);
  await deps.stores.sites.delete(site);
  await audit(deps, actor, 'Site removed', site.name);
}
