/**
 * Firmware library and over-the-air updates (scope 2).
 *
 * Every device moves through its own stages, saved in the database, so any server copy can carry on:
 *   queued -> starting (command sent) -> downloading -> installing -> updated | failed
 * "Updated" is shown only when the device itself reports the new version with its readings.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  can, compareVersions, connectivity, expectedIntervalAt, FIRMWARE_MAX_BYTES, getType, OPEN_STAGES, UPDATE_WAIT, VERSION_TEXT,
  type Confirmation, type FirmwareDto, type FirmwareUpload, type UpdateCandidate, type UpdateDeviceDto, type UpdateInput, type UpdateJobDto, type UpdateStage,
} from '@kgp/shared';
import type { Config } from '../config.ts';
import type { DeviceWithState } from '../store/devices.ts';
import type { Firmware, UpdateDevice, UpdateJob } from '../store/updates.ts';
import type { User } from '../store/users.ts';
import { toPrincipal } from './auth.ts';
import { handleStatusMessage, slugFromStatusTopic, type CommandDeps } from './commands.ts';
import { confirmed } from './confirm.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { visibleDevicesWithSites } from './fleet.ts';
import { forgetNewest, latestVersions } from './newest-firmware.ts';
import { retentionOf } from './settings.ts';
import { inspectImage } from './firmware-image.ts';

export interface UpdateDeps extends Omit<CommandDeps, 'config'> {
  config: Pick<Config, 'commands' | 'downloadOrigin' | 'rawRetentionDays'>;
  /** Raises or ends the "update failed" alert. */
  onUpdateOutcome?: (d: UpdateDevice, version: string, ok: boolean) => Promise<void>;
}

/** So a thousand devices never download at the same moment. */
export const UPDATES_AT_ONCE = 20;
/** A device that still reports the old version this long after "installing" went back to it by itself. */
const RETURNED_AFTER_MS = 20_000;
const rid = (n = 9) => randomBytes(n).toString('base64url');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const typeLabel = (key: string) => getType(key)?.label ?? key;

function mustBeAdmin(user: User) {
  if (!can(toPrincipal(user), 'ota')) throw new ForbiddenError('Only an Admin can upload firmware or update devices.');
}

async function audit(deps: Pick<UpdateDeps, 'stores' | 'clock'>, by: { id: string; name: string }, action: string, detail: string, extra: { reason?: string; deviceId?: string; deviceName?: string; result?: 'ok' | 'failed' } = {}) {
  await deps.stores.audit.append({ id: rid(), at: deps.clock().toISOString(), userId: by.id, userName: by.name, action, result: 'ok', detail, ...extra });
}

// ---------------------------------------------------------------- library

export async function listFirmware(deps: Pick<UpdateDeps, 'stores'>): Promise<FirmwareDto[]> {
  const list = await deps.stores.updates.listFirmware();
  const latest = latestVersions(list);
  return list.map((f): FirmwareDto => ({
    id: f.id, typeKey: f.typeKey, typeLabel: typeLabel(f.typeKey), version: f.version, notes: f.notes, fileName: f.fileName, size: f.size, sha256: f.sha256,
    chip: f.chip, uploadedByName: f.uploadedByName, uploadedAt: f.uploadedAt, latest: latest.get(f.typeKey) === f.version, pushed: Boolean(f.pushedAt),
  })).sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || compareVersions(b.version, a.version));
}

export async function uploadFirmware(deps: Pick<UpdateDeps, 'stores' | 'clock'>, user: User, input: FirmwareUpload): Promise<FirmwareDto[]> {
  mustBeAdmin(user);
  const errors: string[] = [];
  const type = getType(input.typeKey);
  if (!type) errors.push('Choose the device type.');
  const version = input.version.trim();
  if (!VERSION_TEXT.test(version)) errors.push('Write the version as three numbers, for example 1.0.2.');
  const notes = input.notes.replace(/[\u0000-\u0009\u000b-\u001f\u007f]+/g, ' ').trim();
  if (!notes) errors.push('Write what changed in this version.');
  if (notes.length > 1000) errors.push('Keep the release notes to 1,000 characters or fewer.');
  const fileName = input.fileName.replace(/[^\w.() -]/g, '_').slice(-120);
  if (!/\.bin$/i.test(fileName)) errors.push('Choose a .bin file.');
  if (errors.length) throw new InputError(errors);
  if (input.data.length > Math.ceil(FIRMWARE_MAX_BYTES / 3) * 4) throw new InputError([`The file is larger than ${FIRMWARE_MAX_BYTES / 1024 / 1024} MB.`]);
  const file = Buffer.from(input.data, 'base64');
  const { chip, sha256 } = inspectImage(file, version);
  const f = {
    id: `${input.typeKey}-${version}`, typeKey: input.typeKey, version, notes, fileName, size: file.length, sha256, chip,
    uploadedById: user.id, uploadedByName: user.name, uploadedAt: deps.clock().toISOString(),
  };
  if (!(await deps.stores.updates.addFirmware(f, file))) throw new InputError([`Version ${version} was already used for ${type!.label}. Raise the version number.`]);
  forgetNewest();
  await audit(deps, user, 'Firmware uploaded', `${type!.label} ${version}, ${fileName}, ${Math.ceil(file.length / 1024)} KB, SHA-256 ${sha256.slice(0, 16)}…`);
  return listFirmware(deps);
}

export async function deleteFirmware(deps: Pick<UpdateDeps, 'stores' | 'clock'>, user: User, id: string): Promise<FirmwareDto[]> {
  mustBeAdmin(user);
  const f = await deps.stores.updates.firmware(id);
  if (!f) throw new NotFoundError('This firmware version does not exist.');
  if (!(await deps.stores.updates.deleteFirmware(f, deps.clock().toISOString()))) throw new ConflictError('This version was pushed to a device, so it can never be deleted.');
  forgetNewest();
  await audit(deps, user, 'Firmware deleted', `${typeLabel(f.typeKey)} ${f.version} (never pushed)`);
  return listFirmware(deps);
}

// ---------------------------------------------------------------- choosing devices

/** Devices this version fits: same type, replies to commands, set up for updates. */
async function fitting(deps: Pick<UpdateDeps, 'stores' | 'clock'>, user: User, f: Firmware): Promise<{ d: DeviceWithState; siteName: string }[]> {
  const { devices } = await visibleDevicesWithSites(deps.stores, toPrincipal(user));
  return devices.filter(({ device: { device: x } }) => x.typeKey === f.typeKey && !x.archivedAt && x.commandMode === 'json' && x.capabilities.ota)
    .map((x) => ({ d: x.device, siteName: x.site.name })).sort((a, b) => a.d.device.name.localeCompare(b.d.device.name));
}
const isOnline = (d: DeviceWithState, now: Date) => connectivity(d.state.lastSeenAt, expectedIntervalAt(d.device, now), now) === 'online';

async function firmwareOrThrow(deps: Pick<UpdateDeps, 'stores'>, id: string): Promise<Firmware> {
  const f = await deps.stores.updates.firmware(id);
  if (!f) throw new NotFoundError('This firmware version does not exist.');
  return f;
}

export async function candidates(deps: Pick<UpdateDeps, 'stores' | 'clock'>, user: User, firmwareId: string): Promise<{ devices: UpdateCandidate[]; otherDevices: number }> {
  mustBeAdmin(user);
  const f = await firmwareOrThrow(deps, firmwareId);
  const [list, open, all] = await Promise.all([fitting(deps, user, f), deps.stores.updates.open(), visibleDevicesWithSites(deps.stores, toPrincipal(user))]);
  const busy = new Set(open.map((x) => x.deviceId));
  const now = deps.clock();
  const same = all.devices.filter((x) => x.device.device.typeKey === f.typeKey && !x.device.device.archivedAt).length;
  return {
    devices: list.map(({ d, siteName }) => ({
      id: d.device.id, name: d.device.name, siteId: d.device.siteId, siteName, online: isOnline(d, now), busy: busy.has(d.device.id),
      ...(d.state.info?.firmware ? { version: d.state.info.firmware } : {}),
    })),
    // Same type, but their firmware cannot be updated over the air.
    otherDevices: same - list.length,
  };
}

/** Everything that can be wrong with a push, checked before the password, at approval, and again when it runs. */
export async function planUpdate(deps: Pick<UpdateDeps, 'stores' | 'clock'>, user: User, input: UpdateInput) {
  mustBeAdmin(user);
  const f = await firmwareOrThrow(deps, input.firmwareId);
  const fit = await fitting(deps, user, f);
  const ids = input.target.deviceIds && new Set(input.target.deviceIds);
  const chosen = fit.filter(({ d }) => (ids ? ids.has(d.device.id) : true) && (!input.target.siteId || d.device.siteId === input.target.siteId));
  const errors: string[] = [];
  if (!Number.isInteger(input.waitMin) || input.waitMin < UPDATE_WAIT.min || input.waitMin > UPDATE_WAIT.max) errors.push(`The waiting limit must be a whole number of minutes from ${UPDATE_WAIT.min} to ${UPDATE_WAIT.max}.`);
  if (ids && chosen.length !== ids.size) errors.push('One of the chosen devices does not fit this firmware or no longer exists. Choose the devices again.');
  if (!chosen.length) errors.push('No device fits this firmware. A device must be of this type, reply to commands and be set up for updates.');
  const test = new Set(input.testDeviceIds ?? []);
  if (test.size) {
    if ([...test].some((x) => !chosen.some(({ d }) => d.device.id === x))) errors.push('The test devices must be among the chosen devices.');
    else if (test.size >= chosen.length) errors.push('Leave at least one device for after the test batch, or send to all at once.');
  }
  const busy = new Set((await deps.stores.updates.open()).map((x) => x.deviceId));
  const clash = chosen.find(({ d }) => busy.has(d.device.id));
  if (clash) errors.push(`${clash.d.device.name} is being updated already. Wait until that ends.`);
  if (errors.length) throw new InputError(errors);
  return { f, chosen, test };
}

/** Creates the job and starts it, after the password and reason or the approval. */
export async function startUpdate(deps: UpdateDeps, user: User, input: UpdateInput, c: Confirmation, approvalId?: string): Promise<UpdateJobDto> {
  if (deps.publisher.unavailable) throw new ConflictError(deps.publisher.unavailable);
  const { f, chosen, test } = await planUpdate(deps, user, input);
  const reason = await confirmed(deps, user.id, c, { action: 'Update pushed' }, 'Nothing was sent.');
  const now = deps.clock().toISOString();
  if (!(await deps.stores.updates.markPushed(f.id, now))) throw new NotFoundError('This firmware version does not exist.');
  const job: UpdateJob = {
    id: `up_${rid()}`, firmwareId: f.id, typeKey: f.typeKey, version: f.version, reason, waitMin: input.waitMin, createdAt: now,
    createdById: user.id, createdByName: user.name, ...(approvalId ? { approvalId } : {}),
  };
  await deps.stores.updates.putJob(job);
  for (const { d, siteName } of chosen) {
    await deps.stores.updates.putDevice({
      jobId: job.id, deviceId: d.device.id, deviceName: d.device.name, slug: d.device.slug, siteId: d.device.siteId, siteName,
      test: test.has(d.device.id), stage: test.size && !test.has(d.device.id) ? 'held' : 'queued', tries: 0,
      ...(d.state.info?.firmware ? { fromVersion: d.state.info.firmware } : {}),
    });
  }
  await audit(deps, user, 'Update pushed', `${typeLabel(f.typeKey)} ${f.version} to ${chosen.length} ${chosen.length === 1 ? 'device' : 'devices'}${test.size ? `, ${test.size} first as a test` : ''} (${job.id}): ${chosen.map((x) => x.d.device.name).join(', ')}`.slice(0, 2000), { reason });
  await runUpdates(deps);
  return jobDto(deps, job, true);
}

// ---------------------------------------------------------------- looking at jobs

async function jobDto(deps: Pick<UpdateDeps, 'stores'>, j: UpdateJob, withDevices: boolean): Promise<UpdateJobDto> {
  const list = await deps.stores.updates.devices(j.id);
  const counts = Object.fromEntries((['held', ...OPEN_STAGES, 'updated', 'failed', 'cancelled'] as UpdateStage[]).map((s) => [s, 0])) as Record<UpdateStage, number>;
  for (const d of list) counts[d.stage]++;
  return {
    id: j.id, firmwareId: j.firmwareId, typeKey: j.typeKey, typeLabel: typeLabel(j.typeKey), version: j.version, reason: j.reason, createdAt: j.createdAt, createdByName: j.createdByName,
    waitMin: j.waitMin, counts, total: list.length,
    ...(withDevices ? {
      devices: list.sort((a, b) => Number(b.test) - Number(a.test) || a.deviceName.localeCompare(b.deviceName)).map((d): UpdateDeviceDto => ({
        deviceId: d.deviceId, deviceName: d.deviceName, siteName: d.siteName, stage: d.stage, test: d.test, tries: d.tries,
        ...(d.fromVersion ? { fromVersion: d.fromVersion } : {}), ...(d.progress !== undefined ? { progress: d.progress } : {}), ...(d.detail ? { detail: d.detail } : {}),
        ...(d.startedAt ? { startedAt: d.startedAt } : {}), ...(d.deadline ? { deadline: d.deadline } : {}), ...(d.endedAt ? { endedAt: d.endedAt } : {}),
      })),
    } : {}),
  };
}
export async function listUpdates(deps: Pick<UpdateDeps, 'stores'>, user: User): Promise<UpdateJobDto[]> {
  mustBeAdmin(user);
  return Promise.all((await deps.stores.updates.jobs(30)).map((j) => jobDto(deps, j, false)));
}
async function jobOrThrow(deps: Pick<UpdateDeps, 'stores'>, id: string): Promise<UpdateJob> {
  const j = await deps.stores.updates.job(id);
  if (!j) throw new NotFoundError('This update does not exist.');
  return j;
}
export async function getUpdate(deps: Pick<UpdateDeps, 'stores'>, user: User, id: string): Promise<UpdateJobDto> {
  mustBeAdmin(user);
  return jobDto(deps, await jobOrThrow(deps, id), true);
}

/** Sends to the rest after the test batch, tries failed devices again, or gives up on the ones not started. */
export async function changeUpdate(deps: UpdateDeps, user: User, id: string, what: 'release' | 'retry' | 'cancel', reason: string, deviceIds?: string[]): Promise<UpdateJobDto> {
  mustBeAdmin(user);
  const job = await jobOrThrow(deps, id);
  const list = (await deps.stores.updates.devices(id)).filter((d) => !deviceIds || deviceIds.includes(d.deviceId));
  if (what === 'release' && (await deps.stores.updates.devices(id)).some((d) => d.test && OPEN_STAGES.includes(d.stage))) throw new ConflictError('The test devices are not finished yet. Wait for them first.');
  const from: UpdateStage[] = what === 'release' ? ['held'] : what === 'retry' ? ['failed'] : ['held', 'queued'];
  const busy = what === 'cancel' ? new Set<string>() : new Set((await deps.stores.updates.open()).map((x) => x.deviceId));
  const pick = list.filter((d) => from.includes(d.stage) && !busy.has(d.deviceId));
  if (!pick.length) throw new ConflictError(what === 'retry' ? 'No failed device can be tried again right now.' : 'There is no waiting device.');
  const now = deps.clock().toISOString();
  let n = 0;
  for (const d of pick) {
    const { detail: _d, progress: _p, endedAt: _e, commandId: _c, linkHash: _l, startedAt: _s, installingAt: _i, deadline: _t, ...rest } = d;
    if (await deps.stores.updates.moveDevice(d, what === 'cancel' ? { ...rest, stage: 'cancelled', endedAt: now } : { ...rest, stage: 'queued' })) n++;
  }
  const words = { release: 'Update sent to the rest', retry: 'Update tried again', cancel: 'Update stopped' };
  await audit(deps, user, words[what], `${typeLabel(job.typeKey)} ${job.version}: ${n} ${n === 1 ? 'device' : 'devices'} (${job.id})`, { reason });
  if (what !== 'cancel') await runUpdates(deps);
  return jobDto(deps, job, true);
}

// ---------------------------------------------------------------- running

async function finish(deps: UpdateDeps, d: UpdateDevice, job: UpdateJob, stage: 'updated' | 'failed', detail?: string): Promise<boolean> {
  const { linkHash: _l, detail: _d, ...rest } = d;
  const next: UpdateDevice = { ...rest, stage, endedAt: deps.clock().toISOString(), ...(detail ? { detail } : {}), ...(stage === 'updated' ? { progress: 100 } : {}) };
  if (!(await deps.stores.updates.moveDevice(d, next))) return false;
  if (d.commandId) await deps.stores.commands.unlock(d.deviceId, d.commandId);
  await audit(deps, { id: job.createdById, name: job.createdByName }, 'Update result', `${job.version}: ${stage === 'updated' ? `Updated${d.fromVersion ? ` from ${d.fromVersion}` : ''}` : `Failed: ${detail}`} (${job.id})`,
    { deviceId: d.deviceId, deviceName: d.deviceName, reason: job.reason, result: stage === 'updated' ? 'ok' : 'failed' });
  await deps.onUpdateOutcome?.(next, job.version, stage === 'updated').catch((err: Error) => deps.log?.(`update alert failed: ${err.message}`));
  return true;
}

async function begin(deps: UpdateDeps, d: UpdateDevice, job: UpdateJob): Promise<void> {
  const now = deps.clock();
  const dev = await deps.stores.devices.get(d.deviceId);
  const fail = (why: string) => finish(deps, d, job, 'failed', why);
  if (!dev || dev.device.archivedAt) { await fail('The device was removed.'); return; }
  // Never queued for an offline device: it fails now and a person decides when to try again.
  if (!isOnline(dev, now)) { await fail('The device is offline. Nothing was sent. Try again when it is online.'); return; }
  const commandId = `upd.${job.id}.${rid(6)}`;
  const deadline = new Date(now.getTime() + job.waitMin * 60_000).toISOString();
  // No other command while it updates.
  if (!(await deps.stores.commands.lock(d.deviceId, commandId, deadline, now.toISOString()))) return; // busy for a moment: next round
  const secret = rid(32);
  const next: UpdateDevice = {
    ...d, stage: 'starting', tries: d.tries + 1, commandId, linkHash: hash(secret), startedAt: now.toISOString(), deadline, progress: 0,
    ...(dev.state.info?.firmware ? { fromVersion: dev.state.info.firmware } : {}),
  };
  if (!(await deps.stores.updates.moveDevice(d, next))) { await deps.stores.commands.unlock(d.deviceId, commandId); return; }
  const f = await deps.stores.updates.firmware(job.firmwareId);
  try {
    if (!f) throw new Error('the file is missing');
    await deps.publisher.publish(deps.config.commands.jsonTopic.replace('{slug}', d.slug), JSON.stringify({
      commandId, action: 'ota', version: job.version, size: f.size, sha256: f.sha256, expiresAt: deadline,
      url: `${deps.config.downloadOrigin}/api/fw/${job.id}/${d.deviceId}/${secret}`,
    }));
  } catch (err) {
    await finish(deps, next, job, 'failed', `Could not be sent: ${(err as Error).message}.`);
  }
}

/**
 * Moves every open update on: starts waiting ones, ends those that took too long, and recognises
 * the new version in the device's own readings. Runs every few seconds; safe on several servers.
 */
export async function runUpdates(deps: UpdateDeps): Promise<number> {
  const open = await deps.stores.updates.open();
  if (!open.length) return 0;
  const jobs = new Map<string, UpdateJob | null>();
  const jobOf = async (id: string) => { if (!jobs.has(id)) jobs.set(id, await deps.stores.updates.job(id)); return jobs.get(id)!; };
  const now = deps.clock().getTime();
  let running = 0;
  for (const d of open.filter((x) => x.stage !== 'queued')) {
    const job = await jobOf(d.jobId);
    if (!job) continue;
    const dev = await deps.stores.devices.get(d.deviceId);
    const reported = dev?.state.info?.firmware;
    const seenAt = Date.parse(dev?.state.lastSeenAt ?? '') || 0;
    const since = Date.parse(d.installingAt ?? d.startedAt!);
    if (reported === job.version && seenAt > since && (d.installingAt || d.fromVersion !== job.version)) await finish(deps, d, job, 'updated');
    else if (d.installingAt && seenAt > since + RETURNED_AFTER_MS && reported) await finish(deps, d, job, 'failed', `The device started again on version ${reported}. It did not keep the new version.`);
    else if (now > Date.parse(d.deadline!)) await finish(deps, d, job, 'failed', `Not finished within ${job.waitMin} minutes (last stage: ${d.stage}).`);
    else running++;
  }
  for (const d of open.filter((x) => x.stage === 'queued').slice(0, Math.max(0, UPDATES_AT_ONCE - running))) {
    const job = await jobOf(d.jobId);
    if (job) await begin(deps, d, job);
  }
  return open.length;
}

/** What a device says about its update, on its status topic. True when the message was about an update. */
export async function handleUpdateStatus(deps: UpdateDeps, topic: string, payload: Uint8Array | string): Promise<boolean> {
  const slug = slugFromStatusTopic(deps.config.commands.statusFilter, topic);
  let m: { commandId?: unknown; stage?: unknown; progress?: unknown; result?: unknown };
  try { m = JSON.parse(typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8')) as typeof m; } catch { return false; }
  if (!slug || typeof m?.commandId !== 'string' || !m.commandId.startsWith('upd.') || m.commandId.length > 64) return false;
  const deviceId = await deps.stores.devices.idForSlug(slug);
  const d = deviceId ? await deps.stores.updates.device(m.commandId.split('.')[1] ?? '', deviceId) : null;
  // Only the device it was sent to, and only for its newest try.
  if (!d || d.commandId !== m.commandId || !OPEN_STAGES.includes(d.stage) || d.stage === 'queued') return true;
  const job = await deps.stores.updates.job(d.jobId);
  if (!job) return true;
  const result = typeof m.result === 'string' ? m.result.slice(0, 80).replace(/[^\w .:-]/g, '') : undefined;
  if (m.stage === 'failed' || (result && result !== 'ok')) {
    await finish(deps, d, job, 'failed', `The device answered "${(result ?? 'failed').replace(/_/g, ' ')}".`);
    return true;
  }
  const order: UpdateStage[] = ['starting', 'downloading', 'installing'];
  const stage = order.includes(m.stage as UpdateStage) ? m.stage as UpdateStage : d.stage;
  if (order.indexOf(stage) < order.indexOf(d.stage)) return true; // messages may arrive out of order
  const progress = typeof m.progress === 'number' && m.progress >= 0 && m.progress <= 100 ? Math.round(m.progress) : undefined;
  await deps.stores.updates.moveDevice(d, {
    ...d, stage, ...(progress !== undefined ? { progress: Math.max(progress, d.progress ?? 0) } : {}),
    ...(stage === 'installing' ? { progress: 100, ...(d.installingAt ? {} : { installingAt: deps.clock().toISOString() }) } : {}),
  });
  return true;
}

/** The file, for the one device and the one try its address was made for (OTA-04, SEC-06). */
export async function downloadFirmware(deps: Pick<UpdateDeps, 'stores' | 'clock'>, jobId: string, deviceId: string, secret: string): Promise<{ file: Buffer; firmware: Firmware } | null> {
  const d = await deps.stores.updates.device(jobId, deviceId);
  if (!d?.linkHash || !['starting', 'downloading'].includes(d.stage) || deps.clock().getTime() > Date.parse(d.deadline ?? '')) return null;
  if (!timingSafeEqual(Buffer.from(d.linkHash), Buffer.from(hash(secret)))) return null;
  const job = await deps.stores.updates.job(jobId);
  const firmware = job && await deps.stores.updates.firmware(job.firmwareId);
  if (!firmware) return null;
  const file = await deps.stores.updates.file(firmware);
  // What is sent is exactly what was checked at upload.
  if (createHash('sha256').update(file).digest('hex') !== firmware.sha256) return null;
  return { file, firmware };
}

/** Every message on a status topic: about an update, or the answer to a command. */
export async function deviceStatus(deps: UpdateDeps, topic: string, payload: Uint8Array | string): Promise<string> {
  const slug = slugFromStatusTopic(deps.config.commands.statusFilter, topic);
  const deviceId = slug ? await deps.stores.devices.idForSlug(slug) : null;
  if (deviceId) {
    const { messagesMonths } = retentionOf(await deps.stores.settings.get(), deps.config);
    await deps.stores.ephemeral.keepDeviceMessage(deviceId, deps.clock().toISOString(), typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8'), randomBytes(6).toString('base64url'), messagesMonths);
  }
  return (await handleUpdateStatus(deps, topic, payload)) ? 'update' : handleStatusMessage(deps, topic, payload);
}
