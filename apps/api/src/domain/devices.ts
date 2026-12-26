import { randomBytes } from 'node:crypto';
import {
  can, getType, SLUG_PATTERN, slugFromName,
  type DeviceAdmin, type DeviceFile, type DeviceFileRow, type DeviceInput, type ImportResult, type ImportRowResult,
} from '@kgp/shared';
import type { Device, DeviceWithState, Site } from '../store/devices.ts';
import { SlugTakenError } from '../store/devices.ts';
import type { Stores } from '../store/index.ts';
import type { AuthedUser } from './auth.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { deviceCache } from './ingest.ts';

export interface DomainDeps {
  stores: Stores;
  clock: () => Date;
}

const rid = () => randomBytes(9).toString('base64url');
// Printable text without control characters or angle brackets.
const SAFE_TEXT = /^[^\u0000-\u001f\u007f<>]+$/;

export const INTERVAL_LIMITS = { min: 5, max: 86_400 };
export const MAX_IMPORT_ROWS = 500;

export function toDeviceAdmin(d: Device, siteName: string, lastSeenAt?: string): DeviceAdmin {
  return {
    id: d.id, slug: d.slug, name: d.name, typeKey: d.typeKey, siteId: d.siteId, siteName, network: d.network,
    ...(d.vendor ? { vendor: d.vendor } : {}), expectedIntervalSec: d.expectedIntervalSec, commandMode: d.commandMode,
    capabilities: { reboot: d.capabilities.reboot }, simulated: d.simulated, createdAt: d.createdAt,
    ...(d.archivedAt ? { archivedAt: d.archivedAt } : {}), ...(lastSeenAt ? { lastSeenAt } : {}),
  };
}

/** Checks one device's fields. Returns plain sentences; empty means valid. */
export function deviceProblems(input: DeviceInput, sites: Site[]): string[] {
  const errors: string[] = [];
  const name = input.name?.trim() ?? '';
  if (!name) errors.push('Enter a device name.');
  else if (name.length > 80) errors.push('Keep the name to 80 characters or fewer.');
  else if (!SAFE_TEXT.test(name)) errors.push('The name cannot contain < or > or control characters.');
  if (input.slug !== undefined && !SLUG_PATTERN.test(input.slug)) {
    errors.push('The device ID may use only lowercase letters, numbers, - and _, must start with a letter or number, and be at most 64 characters.');
  }
  if (!getType(input.typeKey)) errors.push('Choose a device type.');
  if (!sites.some((s) => s.id === input.siteId)) errors.push('Choose a site.');
  if (input.network !== 'WiFi' && input.network !== 'LTE') errors.push('Choose Wi-Fi or LTE.');
  if (input.vendor !== undefined && input.vendor.trim() !== '' && (input.vendor.length > 60 || !SAFE_TEXT.test(input.vendor))) {
    errors.push('Keep the vendor to 60 characters, without < or >.');
  }
  const iv = input.expectedIntervalSec;
  if (!Number.isInteger(iv) || iv < INTERVAL_LIMITS.min || iv > INTERVAL_LIMITS.max) {
    errors.push(`The reporting interval must be a whole number of seconds from ${INTERVAL_LIMITS.min} to ${INTERVAL_LIMITS.max}.`);
  }
  if (input.commandMode !== 'legacy' && input.commandMode !== 'json') errors.push('Choose how the device takes commands.');
  return errors;
}

async function siteNames(stores: Stores): Promise<Map<string, string>> {
  return new Map((await stores.sites.list()).map((s) => [s.id, s.name]));
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, d: { id: string; name: string } | undefined, detail?: string, result: 'ok' | 'failed' | 'denied' = 'ok') {
  return deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result,
    ...(d ? { deviceId: d.id, deviceName: d.name } : {}), ...(detail ? { detail: detail.slice(0, 500) } : {}),
  });
}

/** Every device the user may manage, archived ones included. One index query per allowed site. */
export async function listManagedDevices(deps: DomainDeps, actor: AuthedUser): Promise<DeviceAdmin[]> {
  const sites = (await deps.stores.sites.list()).filter((s) => can(actor, 'manageDevices', s.id));
  const lists = await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)));
  return lists.flatMap((list, i) => list.map((d: DeviceWithState) => toDeviceAdmin(d.device, sites[i]!.name, d.state.lastSeenAt)))
    .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.name.localeCompare(b.name));
}

async function loadManaged(deps: DomainDeps, actor: AuthedUser, id: string): Promise<Device> {
  const d = await deps.stores.devices.getMeta(id);
  // A device at a site the user cannot see does not exist for them.
  if (!d || !can(actor, 'view', d.siteId)) throw new NotFoundError('This device does not exist, or you do not have access to its site.');
  if (!can(actor, 'manageDevices', d.siteId)) throw new ForbiddenError('Only an Admin can change devices.');
  return d;
}

export async function getManagedDevice(deps: DomainDeps, actor: AuthedUser, id: string): Promise<DeviceAdmin> {
  const d = await loadManaged(deps, actor, id);
  const names = await siteNames(deps.stores);
  const full = await deps.stores.devices.get(id);
  return toDeviceAdmin(d, names.get(d.siteId) ?? '', full?.state.lastSeenAt);
}

export async function createDevice(deps: DomainDeps, actor: AuthedUser, input: DeviceInput, opts: { audit?: boolean } = {}): Promise<DeviceAdmin> {
  if (!can(actor, 'manageDevices', input.siteId)) {
    // Do not reveal whether the site exists.
    if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can add devices.');
    throw new InputError(['Choose a site.']);
  }
  const sites = await deps.stores.sites.list();
  const slug = input.slug?.trim() || slugFromName(input.name ?? '');
  const errors = deviceProblems({ ...input, slug }, sites);
  if (errors.length) throw new InputError(errors);
  const device: Device = {
    id: `dev_${randomBytes(8).toString('hex')}`, slug, name: input.name.trim(), typeKey: input.typeKey, siteId: input.siteId,
    network: input.network, ...(input.vendor?.trim() ? { vendor: input.vendor.trim() } : {}),
    expectedIntervalSec: input.expectedIntervalSec, commandMode: input.commandMode,
    capabilities: { reboot: Boolean(input.capabilities?.reboot), ota: false }, simulated: false, createdAt: deps.clock().toISOString(),
  };
  try {
    await deps.stores.devices.create(device);
  } catch (err) {
    if (err instanceof SlugTakenError) throw new InputError([`The device ID "${slug}" is already used by another device (it may be archived).`]);
    throw err;
  }
  // Messages on this topic now belong to the device.
  await deps.stores.discovered.remove(slug);
  deviceCache.clear();
  if (opts.audit !== false) await audit(deps, actor, 'Device added', device, `${getType(device.typeKey)?.label ?? device.typeKey}, topic devices/${slug}/telemetry`);
  return toDeviceAdmin(device, sites.find((s) => s.id === device.siteId)!.name);
}

export async function updateDevice(deps: DomainDeps, actor: AuthedUser, id: string, input: DeviceInput): Promise<DeviceAdmin> {
  const prev = await loadManaged(deps, actor, id);
  if (input.slug !== undefined && input.slug !== prev.slug) {
    throw new InputError(['The device ID cannot be changed, because it is the device\'s MQTT topic. Archive this device and add a new one instead.']);
  }
  if (!can(actor, 'manageDevices', input.siteId)) throw new InputError(['Choose a site.']);
  const sites = await deps.stores.sites.list();
  const errors = deviceProblems({ ...input, slug: prev.slug }, sites);
  if (errors.length) throw new InputError(errors);
  const { vendor: _v, ...rest } = prev;
  const next: Device = {
    ...rest, name: input.name.trim(), typeKey: input.typeKey, siteId: input.siteId, network: input.network,
    ...(input.vendor?.trim() ? { vendor: input.vendor.trim() } : {}),
    expectedIntervalSec: input.expectedIntervalSec, commandMode: input.commandMode,
    capabilities: { ...prev.capabilities, reboot: Boolean(input.capabilities?.reboot) },
  };
  await deps.stores.devices.update(prev, next);
  deviceCache.clear();
  const changed = (['name', 'typeKey', 'siteId', 'network', 'vendor', 'expectedIntervalSec', 'commandMode'] as const)
    .filter((k) => prev[k] !== next[k]).concat(prev.capabilities.reboot !== next.capabilities.reboot ? ['reboot' as never] : []);
  await audit(deps, actor, 'Device edited', next, changed.length ? `Changed: ${changed.join(', ')}` : 'No changes');
  const full = await deps.stores.devices.get(id);
  return toDeviceAdmin(next, sites.find((s) => s.id === next.siteId)!.name, full?.state.lastSeenAt);
}

/**
 * Archiving keeps the device's history and reserves its topic. Messages from an archived device
 * are not applied; they appear under Discovered devices.
 */
export async function setArchived(deps: DomainDeps, actor: AuthedUser, id: string, archived: boolean): Promise<DeviceAdmin> {
  const prev = await loadManaged(deps, actor, id);
  if (Boolean(prev.archivedAt) === archived) throw new ConflictError(archived ? 'This device is already archived.' : 'This device is not archived.');
  const { archivedAt: _a, ...rest } = prev;
  const next: Device = archived ? { ...rest, archivedAt: deps.clock().toISOString() } : rest;
  await deps.stores.devices.update(prev, next);
  if (!archived) await deps.stores.discovered.remove(prev.slug);
  deviceCache.clear();
  await audit(deps, actor, archived ? 'Device archived' : 'Device restored', next);
  const names = await siteNames(deps.stores);
  return toDeviceAdmin(next, names.get(next.siteId) ?? '');
}

// ---------- JSON import and export ----------

export function deviceFileRow(d: DeviceAdmin): DeviceFileRow {
  return {
    name: d.name, slug: d.slug, type: d.typeKey, site: d.siteName, network: d.network,
    ...(d.vendor ? { vendor: d.vendor } : {}), intervalSeconds: d.expectedIntervalSec, commandMode: d.commandMode, canReboot: d.capabilities.reboot,
  };
}

export async function exportDevices(deps: DomainDeps, actor: AuthedUser, includeArchived: boolean): Promise<DeviceFile> {
  const list = (await listManagedDevices(deps, actor)).filter((d) => includeArchived || !d.archivedAt);
  await deps.stores.audit.append({ id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action: 'Devices exported', result: 'ok', detail: `${list.length} devices` });
  return { format: 'kgp-console-devices', version: 1, exportedAt: deps.clock().toISOString(), devices: list.map(deviceFileRow) };
}

export function importTemplate(): DeviceFile {
  return {
    format: 'kgp-console-devices', version: 1,
    devices: [
      { name: 'EXAMPLE-OVERHEAD-TANK', slug: 'example-overhead-tank', type: 'tank', site: 'Bhimavaram', network: 'WiFi', vendor: '', intervalSeconds: 15, commandMode: 'legacy', canReboot: false },
    ],
  };
}

/**
 * Checks every row first. With `dryRun` nothing is saved. Otherwise only a file with no errors is
 * imported, one device at a time; the result says exactly which rows were created.
 */
export async function importDevices(deps: DomainDeps, actor: AuthedUser, file: DeviceFile, dryRun: boolean): Promise<ImportResult> {
  if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can import devices.');
  if (file.devices.length > MAX_IMPORT_ROWS) throw new InputError([`A file can hold at most ${MAX_IMPORT_ROWS} devices. Split it into smaller files.`]);
  const sites = (await deps.stores.sites.list()).filter((s) => can(actor, 'manageDevices', s.id));
  const byName = new Map(sites.map((s) => [s.name.trim().toLowerCase(), s]));
  const seen = new Map<string, number>();
  const rows: (ImportRowResult & { input?: DeviceInput })[] = [];
  for (const [i, r] of file.devices.entries()) {
    const site = byName.get(String(r.site ?? '').trim().toLowerCase());
    const input: DeviceInput = {
      name: String(r.name ?? ''), slug: (r.slug?.trim() || slugFromName(String(r.name ?? ''))), typeKey: String(r.type ?? ''),
      siteId: site?.id ?? '', network: r.network, ...(r.vendor ? { vendor: String(r.vendor) } : {}),
      expectedIntervalSec: r.intervalSeconds ?? 15, commandMode: r.commandMode ?? 'legacy', capabilities: { reboot: Boolean(r.canReboot) },
    };
    const errors = deviceProblems(input, sites).map((e) => (e === 'Choose a site.' ? `Unknown site "${String(r.site ?? '').slice(0, 60)}". Add the site first, or fix the spelling.` : e));
    if (errors.length === 0 && input.slug) {
      if (seen.has(input.slug)) errors.push(`The device ID "${input.slug}" appears twice in this file (row ${seen.get(input.slug)! + 1}).`);
      else if (await deps.stores.devices.idForSlug(input.slug)) errors.push(`The device ID "${input.slug}" is already used by another device.`);
      seen.set(input.slug, i);
    }
    rows.push({ row: i + 1, name: input.name.slice(0, 80), slug: input.slug ?? '', status: errors.length ? 'error' : 'ok', errors, input });
  }
  const valid = rows.filter((r) => r.status === 'ok').length;
  const clean = rows.map(({ input: _i, ...r }) => r);
  if (dryRun || valid !== rows.length) return { dryRun: true, total: rows.length, valid, created: 0, rows: clean };

  let created = 0;
  for (const r of rows) {
    try {
      await createDevice(deps, actor, r.input!, { audit: false });
      r.status = 'created';
      created++;
    } catch (err) {
      r.status = 'failed';
      r.errors = err instanceof InputError ? err.errors : ['Could not save this device. Try importing it again.'];
    }
  }
  await deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action: 'Devices imported',
    result: created === rows.length ? 'ok' : 'failed', detail: `${created} of ${rows.length} created`,
  });
  return { dryRun: false, total: rows.length, valid, created, rows: rows.map(({ input: _i, ...r }) => r) };
}
