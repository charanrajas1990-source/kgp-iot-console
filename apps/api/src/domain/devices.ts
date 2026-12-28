import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import {
  can, devicePasswordProblem, DEVICE_TYPE_KEYS, getType, SLUG_PATTERN, slugFromName, starterCode, starterFileName,
  intervalPlanProblems, PHOTO_MAX_BYTES, PHOTO_SMALL_MAX_BYTES, type PhotoInput, type Confirmation, type DeviceAdmin, type DeviceFile, type DeviceFileRow, type DeviceInput, type ImportResult, type ImportRowResult,
} from '@kgp/shared';
import type { Device, DeviceState, DeviceWithState, Site } from '../store/devices.ts';
import { SlugTakenError } from '../store/devices.ts';
import type { Stores } from '../store/index.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import { SIGN_OUT_TOPIC } from '../mqtt/topic.ts';
import { deviceSecrets } from '../store/device-secrets.ts';
import type { AuthedUser } from './auth.ts';
import { newestFirmware, withUpdateFlag } from './newest-firmware.ts';
import { confirmed } from './confirm.ts';
import { hashPassword } from './password.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { deviceCache } from './ingest.ts';
import { imageType } from './settings.ts';

export interface DomainDeps {
  stores: Stores;
  clock: () => Date;
}

const rid = () => randomBytes(9).toString('base64url');
// Printable text without control characters or angle brackets.
const SAFE_TEXT = /^[^\u0000-\u001f\u007f<>]+$/;

export const INTERVAL_LIMITS = { min: 5, max: 86_400 };
export const MAX_IMPORT_ROWS = 500;

export function toDeviceAdmin(d: Device, siteName: string, state?: Partial<DeviceState>, newest?: Map<string, string>): DeviceAdmin {
  const lastSeenAt = state?.lastSeenAt;
  return {
    ...(d.lat !== undefined && d.lng !== undefined ? { lat: d.lat, lng: d.lng } : {}),
    ...(state?.gps ? { gpsAt: state.gps.at } : {}), ...(d.photoAt ? { photoAt: d.photoAt } : {}),
    ...(state?.mode ? { mode: state.mode } : {}), ...(state?.info ? { info: withUpdateFlag(state.info, newest?.get(d.typeKey))! } : {}),
    // A device that never sent anything has no history and, being offline, can have had no commands.
    deletable: !lastSeenAt,
    id: d.id, slug: d.slug, name: d.name, typeKey: d.typeKey, siteId: d.siteId, siteName, network: d.network,
    ...(d.vendor ? { vendor: d.vendor } : {}), expectedIntervalSec: d.expectedIntervalSec, commandMode: d.commandMode,
    capabilities: { reboot: d.capabilities.reboot, ota: d.capabilities.ota }, simulated: d.simulated, createdAt: d.createdAt,
    ...(d.idleIntervalSec !== undefined ? { idleIntervalSec: d.idleIntervalSec } : {}), ...(d.liveFrom && d.liveTo ? { liveFrom: d.liveFrom, liveTo: d.liveTo } : {}),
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
  const hasLat = input.lat !== undefined && input.lat !== null;
  const hasLng = input.lng !== undefined && input.lng !== null;
  if (hasLat !== hasLng) errors.push('Enter both latitude and longitude, or neither.');
  else if (hasLat && (!Number.isFinite(input.lat) || input.lat! < -90 || input.lat! > 90 || !Number.isFinite(input.lng) || input.lng! < -180 || input.lng! > 180)) {
    errors.push('Latitude must be from -90 to 90 and longitude from -180 to 180.');
  }
  if (input.idleIntervalSec != null) {
    errors.push(...intervalPlanProblems({
      liveSec: iv, idleSec: input.idleIntervalSec, ...(input.liveFrom ? { liveFrom: input.liveFrom } : {}), ...(input.liveTo ? { liveTo: input.liveTo } : {}),
    }).filter((x) => !x.startsWith('The live interval')));
    if (input.idleIntervalSec > iv && !input.liveFrom) errors.push('Give the live window: the idle interval applies outside it.');
  }
  return errors;
}

/** The two speeds as stored: nothing extra when the device always reports at the live one. */
function speeds(live: number, idle: number | null | undefined, from?: string | null, to?: string | null): Pick<Device, 'expectedIntervalSec' | 'idleIntervalSec' | 'liveFrom' | 'liveTo'> {
  return { expectedIntervalSec: live, ...(idle != null && idle > live && from && to ? { idleIntervalSec: idle, liveFrom: from, liveTo: to } : {}) };
}

async function siteNames(stores: Stores): Promise<Map<string, string>> {
  return new Map((await stores.sites.list()).map((s) => [s.id, s.name]));
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, d: { id: string; name: string } | undefined, detail?: string, result: 'ok' | 'failed' | 'denied' = 'ok', reason?: string) {
  return deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result, ...(reason ? { reason } : {}),
    ...(d ? { deviceId: d.id, deviceName: d.name } : {}), ...(detail ? { detail: detail.slice(0, 500) } : {}),
  });
}

/** Every device the user may manage, archived ones included. One index query per allowed site. */
export async function listManagedDevices(deps: DomainDeps, actor: AuthedUser): Promise<DeviceAdmin[]> {
  const sites = (await deps.stores.sites.list()).filter((s) => can(actor, 'manageDevices', s.id));
  const lists = await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)));
  const newest = await newestFirmware(deps.stores);
  return lists.flatMap((list, i) => list.map((d: DeviceWithState) => toDeviceAdmin(d.device, sites[i]!.name, d.state, newest)))
    .sort((a, b) => Number(Boolean(a.archivedAt)) - Number(Boolean(b.archivedAt)) || a.name.localeCompare(b.name));
}

async function loadManaged(deps: DomainDeps, actor: AuthedUser, id: string): Promise<Device> {
  const d = await deps.stores.devices.getMeta(id);
  // A device at a site the user cannot see does not exist for them.
  if (!d || !can(actor, 'view', d)) throw new NotFoundError('This device does not exist, or you do not have access to its site.');
  if (!can(actor, 'manageDevices', d.siteId)) throw new ForbiddenError('Only an Admin can change devices.');
  return d;
}

export async function getManagedDevice(deps: DomainDeps, actor: AuthedUser, id: string): Promise<DeviceAdmin> {
  const d = await loadManaged(deps, actor, id);
  const names = await siteNames(deps.stores);
  const full = await deps.stores.devices.get(id);
  return toDeviceAdmin(d, names.get(d.siteId) ?? '', full?.state);
}

const position = (input: DeviceInput) => (input.lat !== undefined && input.lat !== null && input.lng !== undefined && input.lng !== null
  ? { lat: Number(input.lat), lng: Number(input.lng) } : {});

/** Password and reason for adding, deleting or importing (scope 1.1, 1.2). Returns the cleaned reason. */
async function confirm(deps: DomainDeps, actor: AuthedUser, c: Confirmation | undefined, action: string, d?: { id: string; name: string }): Promise<string> {
  return confirmed(deps, actor.id, c, { action, ...(d ? { deviceId: d.id, deviceName: d.name } : {}) });
}

export async function createDevice(deps: DomainDeps, actor: AuthedUser, input: DeviceInput, opts: { audit?: boolean; confirmed?: boolean; checkOnly?: boolean } = {}): Promise<DeviceAdmin | null> {
  if (!can(actor, 'manageDevices', input.siteId)) {
    // Do not reveal whether the site exists.
    if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can add devices.');
    throw new InputError(['Choose a site.']);
  }
  const sites = await deps.stores.sites.list();
  const slug = input.slug?.trim() || slugFromName(input.name ?? '');
  const errors = deviceProblems({ ...input, slug }, sites);
  if (!errors.length && (await deps.stores.devices.idForSlug(slug))) errors.push(`The device ID "${slug}" is already used by another device (it may be archived).`);
  if (errors.length) throw new InputError(errors);
  // The form checks its fields before asking for the password.
  if (opts.checkOnly) return null;
  const reason = opts.confirmed ? undefined : await confirm(deps, actor, input.confirm, 'Device added');
  // Without its own idle speed, a new device takes the one an Admin set for its type.
  const plan = input.idleIntervalSec === undefined ? (await deps.stores.settings.get()).typeIntervals?.[input.typeKey] : undefined;
  const device: Device = {
    id: `dev_${randomBytes(8).toString('hex')}`, slug, name: input.name.trim(), typeKey: input.typeKey, siteId: input.siteId,
    network: input.network, ...(input.vendor?.trim() ? { vendor: input.vendor.trim() } : {}),
    ...speeds(input.expectedIntervalSec, plan?.idleSec ?? input.idleIntervalSec, plan?.liveFrom ?? input.liveFrom, plan?.liveTo ?? input.liveTo),
    ...(input.idleIntervalSec != null ? { intervalCustom: true } : {}), commandMode: input.commandMode,
    capabilities: { reboot: Boolean(input.capabilities?.reboot), ota: Boolean(input.capabilities?.ota) && input.commandMode === 'json' }, simulated: false, createdAt: deps.clock().toISOString(),
    ...position(input),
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
  if (opts.audit !== false) await audit(deps, actor, 'Device added', device, `${getType(device.typeKey)?.label ?? device.typeKey}, topic devices/${slug}/telemetry`, 'ok', reason);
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
  const { vendor: _v, lat: _la, lng: _ln, idleIntervalSec: _i, liveFrom: _f, liveTo: _t, ...rest } = prev;
  // A form that does not send the idle speed leaves it as it was.
  const speed = input.idleIntervalSec === undefined
    ? speeds(input.expectedIntervalSec, prev.idleIntervalSec, prev.liveFrom, prev.liveTo)
    : speeds(input.expectedIntervalSec, input.idleIntervalSec, input.liveFrom, input.liveTo);
  const speedChanged = speed.expectedIntervalSec !== prev.expectedIntervalSec || speed.idleIntervalSec !== prev.idleIntervalSec || speed.liveFrom !== prev.liveFrom || speed.liveTo !== prev.liveTo;
  const next: Device = {
    ...rest, ...position(input), name: input.name.trim(), typeKey: input.typeKey, siteId: input.siteId, network: input.network,
    ...(input.vendor?.trim() ? { vendor: input.vendor.trim() } : {}),
    ...speed, ...(speedChanged ? { intervalCustom: true } : {}), commandMode: input.commandMode,
    capabilities: { reboot: Boolean(input.capabilities?.reboot), ota: input.commandMode === 'json' && Boolean(input.capabilities?.ota ?? prev.capabilities.ota) },
  };
  await deps.stores.devices.update(prev, next);
  deviceCache.clear();
  const changed = (['name', 'typeKey', 'siteId', 'network', 'vendor', 'expectedIntervalSec', 'idleIntervalSec', 'liveFrom', 'liveTo', 'commandMode', 'lat', 'lng'] as const)
    .filter((k) => prev[k] !== next[k]).concat(prev.capabilities.reboot !== next.capabilities.reboot ? ['reboot' as never] : []).concat(prev.capabilities.ota !== next.capabilities.ota ? ['updates over the air' as never] : []);
  await audit(deps, actor, 'Device edited', next, changed.length ? `Changed: ${changed.join(', ')}` : 'No changes');
  const full = await deps.stores.devices.get(id);
  return toDeviceAdmin(next, sites.find((s) => s.id === next.siteId)!.name, full?.state);
}

/** Sets or takes away the device's photo. The browser made it small; what arrives is checked again here. */
export async function setDevicePhoto(deps: DomainDeps, actor: AuthedUser, id: string, photo: PhotoInput | null): Promise<DeviceAdmin> {
  const prev = await loadManaged(deps, actor, id);
  const { photoAt: had, ...rest } = prev;
  if (photo) {
    for (const [data, max] of [[photo.full, PHOTO_MAX_BYTES], [photo.small, PHOTO_SMALL_MAX_BYTES]] as const) {
      const b = Buffer.from(data, 'base64');
      if (imageType(b) !== 'image/jpeg') throw new InputError(['The photo could not be read. Choose another picture.']);
      if (b.length > max) throw new InputError(['The photo is too large. Choose another picture.']);
    }
    await deps.stores.devices.putPhoto(id, photo);
  }
  const next: Device = photo ? { ...rest, photoAt: deps.clock().toISOString() } : rest;
  await deps.stores.devices.update(prev, next);
  if (!photo) await deps.stores.devices.deletePhoto(id);
  deviceCache.clear();
  if (photo || had) await audit(deps, actor, 'Device edited', next, photo ? (had ? 'Photo replaced' : 'Photo added') : 'Photo removed');
  return getManagedDevice(deps, actor, id);
}

/**
 * Deletes a device that never sent data and never had a command (DEV-07). A device with history
 * can only be archived, so no record is lost. Its ID becomes free for a corrected entry.
 */
export async function deleteDevice(deps: DomainDeps, actor: AuthedUser, id: string, c: Confirmation | undefined): Promise<void> {
  const d = await loadManaged(deps, actor, id);
  const full = await deps.stores.devices.get(id);
  const refuse = 'This device has sent data or had commands, so it cannot be deleted. Archive it instead; its history stays.';
  if (full?.state.lastSeenAt || (await deps.stores.commands.forDevice(id, 1)).length) throw new ConflictError(refuse);
  const reason = await confirm(deps, actor, c, 'Device deleted', d);
  if (!(await deps.stores.devices.delete(d))) throw new ConflictError(refuse);
  deviceCache.clear();
  await audit(deps, actor, 'Device deleted', d, `ID ${d.slug} is free again`, 'ok', reason);
}

/** Ends a device's connection to the broker. Without a broker there is no connection to end. */
async function signOut(deps: { publisher?: CommandPublisher }, slug: string): Promise<void> {
  if (!deps.publisher || deps.publisher.unavailable) return;
  // The broker also asks the database again within half a minute, so a lost message only delays a new sign-in check.
  await deps.publisher.publish(SIGN_OUT_TOPIC + slug, '').catch(() => undefined);
}

/** When this device's connection password was made, never the password. */
export async function connectionInfo(deps: DomainDeps, actor: AuthedUser, id: string) {
  await loadManaged(deps, actor, id);
  return deviceSecrets(deps.stores.db).info(id);
}

/**
 * A new password for the device's broker sign-in: random, or `own`, typed by the Admin. It is returned this once; the
 * old one stops working at once. A typed one can be guessed more easily, so its hash is a slow one with salt.
 */
export async function newConnectionPassword(deps: DomainDeps & { publisher: CommandPublisher }, actor: AuthedUser, id: string, c: Confirmation, own?: string): Promise<{ userName: string; password: string }> {
  const d = await loadManaged(deps, actor, id);
  if (d.archivedAt) throw new ConflictError('This device is archived. Restore it first.');
  const problem = own === undefined ? null : devicePasswordProblem(own, d.slug);
  if (problem) throw new InputError([problem]);
  const secrets = deviceSecrets(deps.stores.db);
  const first = !(await secrets.info(id));
  const reason = await confirm(deps, actor, c, 'Connection password made', d);
  const password = own ?? randomBytes(24).toString('base64url');
  const hash = own === undefined ? createHash('sha256').update(password).digest('hex') : await hashPassword(own, 2 ** 14);
  const by = await deps.stores.users.get(actor.id);
  await secrets.put(id, { hash, madeAt: deps.clock().toISOString(), madeByName: by?.name ?? '' });
  await signOut(deps, d.slug);
  await audit(deps, actor, 'Connection password made', d, `${first ? 'The first one' : 'The old one no longer works'}, ${own === undefined ? 'made by the console' : 'chosen by the Admin'}`, 'ok', reason);
  return { userName: d.slug, password };
}

/** Let's Encrypt, which certifies our server: its public root certificates, from the list that comes with Node.js. */
const ROOTS = rootCertificates.filter((c) => /CN=ISRG Root X[12]$/m.test(new X509Certificate(c).subject)).join('\n');

/** The starter code file for one device (DEV-04/05). */
export async function deviceStarterCode(deps: DomainDeps & { starter: { mqttHost: string; mqttPort: number }; topics: { command: string; status: string } }, actor: AuthedUser, id: string): Promise<{ fileName: string; text: string }> {
  const d = await deps.stores.devices.getMeta(id);
  if (!d || !can(actor, 'view', d)) throw new NotFoundError('This device does not exist, or you do not have access to it.');
  if (actor.role !== 'Admin' && actor.role !== 'Vendor') throw new ForbiddenError('Only an Admin or the device\'s vendor can download its starter code.');
  const text = starterCode(
    { name: d.name, slug: d.slug, typeKey: d.typeKey, network: d.network, intervalSec: d.expectedIntervalSec },
    { mqttHost: deps.starter.mqttHost, mqttPort: deps.starter.mqttPort, telemetryTopic: 'devices/{slug}/telemetry', commandTopic: deps.topics.command, statusTopic: deps.topics.status, rootCertificates: ROOTS },
  );
  await audit(deps, actor, 'Starter code downloaded', d);
  return { fileName: starterFileName(d), text };
}

/**
 * Archiving keeps the device's history and reserves its topic. Messages from an archived device
 * are not applied; they appear under Discovered devices.
 */
export async function setArchived(deps: DomainDeps & { publisher?: CommandPublisher }, actor: AuthedUser, id: string, archived: boolean): Promise<DeviceAdmin> {
  const prev = await loadManaged(deps, actor, id);
  if (Boolean(prev.archivedAt) === archived) throw new ConflictError(archived ? 'This device is already archived.' : 'This device is not archived.');
  const { archivedAt: _a, ...rest } = prev;
  const next: Device = archived ? { ...rest, archivedAt: deps.clock().toISOString() } : rest;
  await deps.stores.devices.update(prev, next);
  if (!archived) await deps.stores.discovered.remove(prev.slug);
  deviceCache.clear();
  if (archived) await signOut(deps, next.slug);
  await audit(deps, actor, archived ? 'Device archived' : 'Device restored', next);
  const names = await siteNames(deps.stores);
  return toDeviceAdmin(next, names.get(next.siteId) ?? '', (await deps.stores.devices.get(id))?.state);
}

// ---------- Import and export (the browser reads Excel and CSV files into these rows) ----------

/** A type in a file may be its key ("street_light") or its name ("Street Light"). */
function typeFromCell(cell: string): string {
  const c = cell.trim();
  if (getType(c)) return c;
  const lower = c.toLowerCase();
  return DEVICE_TYPE_KEYS.find((k) => getType(k)!.label.toLowerCase() === lower) ?? c;
}

export function deviceFileRow(d: DeviceAdmin): DeviceFileRow {
  return {
    name: d.name, slug: d.slug, type: d.typeKey, site: d.siteName, network: d.network,
    ...(d.vendor ? { vendor: d.vendor } : {}), intervalSeconds: d.expectedIntervalSec, commandMode: d.commandMode, canReboot: d.capabilities.reboot,
    ...(d.lat !== undefined ? { latitude: d.lat, longitude: d.lng } : {}),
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
      { name: 'EXAMPLE-OVERHEAD-TANK', slug: 'example-overhead-tank', type: 'tank', site: 'Bhimavaram', network: 'WiFi', vendor: '', intervalSeconds: 60, commandMode: 'json', canReboot: true, latitude: 16.5449, longitude: 81.5212 },
    ],
  };
}

/**
 * Checks every row first. With `dryRun` nothing is saved. Otherwise only a file with no errors is
 * imported, one device at a time; the result says exactly which rows were created.
 */
export async function importDevices(deps: DomainDeps, actor: AuthedUser, file: DeviceFile, dryRun: boolean, c?: Confirmation): Promise<ImportResult> {
  if (!can(actor, 'manageDevices')) throw new ForbiddenError('Only an Admin can import devices.');
  if (file.devices.length > MAX_IMPORT_ROWS) throw new InputError([`A file can hold at most ${MAX_IMPORT_ROWS} devices. Split it into smaller files.`]);
  const sites = (await deps.stores.sites.list()).filter((s) => can(actor, 'manageDevices', s.id));
  const byName = new Map(sites.map((s) => [s.name.trim().toLowerCase(), s]));
  const seen = new Map<string, number>();
  const rows: (ImportRowResult & { input?: DeviceInput })[] = [];
  for (const [i, r] of file.devices.entries()) {
    const site = byName.get(String(r.site ?? '').trim().toLowerCase());
    const typeKey = typeFromCell(String(r.type ?? ''));
    const input: DeviceInput = {
      name: String(r.name ?? ''), slug: (r.slug?.trim() || slugFromName(String(r.name ?? ''))), typeKey,
      siteId: site?.id ?? '', network: r.network, ...(r.vendor ? { vendor: String(r.vendor) } : {}),
      expectedIntervalSec: r.intervalSeconds ?? 60, commandMode: r.commandMode ?? 'json', capabilities: { reboot: r.canReboot ?? true, ota: r.canReboot ?? true },
      ...(r.latitude !== undefined || r.longitude !== undefined ? { lat: r.latitude, lng: r.longitude } : {}),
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

  const reason = await confirm(deps, actor, c, 'Devices imported');
  let created = 0;
  for (const r of rows) {
    try {
      await createDevice(deps, actor, r.input!, { audit: false, confirmed: true });
      r.status = 'created';
      created++;
    } catch (err) {
      r.status = 'failed';
      r.errors = err instanceof InputError ? err.errors : ['Could not save this device. Try importing it again.'];
    }
  }
  await deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action: 'Devices imported',
    result: created === rows.length ? 'ok' : 'failed', detail: `${created} of ${rows.length} created`, reason,
  });
  return { dryRun: false, total: rows.length, valid, created, rows: rows.map(({ input: _i, ...r }) => r) };
}
