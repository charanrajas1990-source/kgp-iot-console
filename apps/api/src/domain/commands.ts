import { randomBytes } from 'node:crypto';
import {
  can, connectivity, expectedIntervalAt, FEATURES, getType,
  type Confirmation, type CommandAction, type CommandDto, type ControlActionInfo, type ControlInfo, type DeviceTypeDef,
  type RebootManyInput, type RebootManyResult, type SendCommandInput,
} from '@kgp/shared';
import type { Config } from '../config.ts';
import type { LivePush } from '../live/push.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import type { Command } from '../store/commands.ts';
import type { DeviceWithState } from '../store/devices.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { visibleDevicesWithSites } from './fleet.ts';
import { toPrincipal } from './auth.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { ApprovedConfirmation, checkPassword, cleanReason, confirmed } from './confirm.ts';

export interface CommandDeps {
  stores: Stores;
  clock: () => Date;
  publisher: CommandPublisher;
  live: LivePush;
  config: Pick<Config, 'commands'>;
  /** Told how each command ended: raises or ends the "command failed" alert. */
  onOutcome?: (c: Command, ok: boolean) => Promise<void>;
  log?: (msg: string) => void;
}

const rid = () => randomBytes(9).toString('base64url');
export const REBOOT_BATCH = { size: 10, pauseMs: 2000 };
/** A legacy command has no reply; the lock only stops a double press. */
const LEGACY_LOCK_MS = 3000;

export function toCommandDto(c: Command): CommandDto {
  return {
    id: c.id, deviceId: c.deviceId, deviceName: c.deviceName, siteId: c.siteId, action: c.action, actionLabel: c.actionLabel,
    mode: c.mode, status: c.status, reason: c.reason, userName: c.userName, createdAt: c.createdAt, deadline: c.deadline,
    ...(c.repliedAt ? { repliedAt: c.repliedAt } : {}), ...(c.detail ? { detail: c.detail } : {}),
  };
}

function actionLabel(type: DeviceTypeDef, action: CommandAction): string {
  if (action === 'reboot') return 'Reboot';
  if (action === 'schedule') return 'Send schedule';
  if (action === 'interval') return 'Reporting speed';
  return type.controlLabels?.[action] ?? (action === 'on' ? 'Turn on' : action === 'off' ? 'Turn off' : 'Auto');
}

/** A reading counts as fresh if it arrived within two reporting intervals. */
const freshWithin = (d: DeviceWithState) => 2 * d.device.expectedIntervalSec * 1000;

/** The one place that decides whether an action may be sent to a device right now. */
function actionCheck(deps: Pick<CommandDeps, 'publisher'>, d: DeviceWithState, type: DeviceTypeDef, action: CommandAction, now: Date): string | undefined {
  const own = deps.publisher.cannot?.(d.device.slug, action);
  if (own) return own;
  if (action === 'reboot') {
    if (!FEATURES.reboot || !d.device.capabilities.reboot) return 'This device is not set up for remote reboot.';
    if (d.device.commandMode !== 'json') return 'Reboot needs firmware that replies to commands (JSON mode).';
    return undefined;
  }
  if (action === 'interval') return d.device.commandMode === 'json' ? undefined : 'Changing the reporting speed needs firmware that replies to commands (JSON mode).';
  if (action === 'schedule' && d.device.commandMode !== 'json') return 'Sending a schedule needs firmware that replies to commands (JSON mode).';
  if (!type.controllable) return 'This device reports readings only and has no remote control.';
  if (action === 'auto' && d.device.commandMode === 'legacy') {
    return 'Not available: this device’s firmware only understands ON and OFF.';
  }
  if (type.key === 'gps_tracker' && action === 'off') {
    const seen = d.state.lastSeenAt ? Date.parse(d.state.lastSeenAt) : 0;
    const speed = d.state.values.speed;
    if (!seen || now.getTime() - seen > freshWithin(d)) return 'Allowed only with a fresh reading that shows the vehicle is stopped. Wait for the next reading.';
    if (speed !== 0) return `Allowed only when the vehicle is stopped. Latest speed: ${typeof speed === 'number' ? speed : 'unknown'} km/h.`;
  }
  return undefined;
}

function blockedReason(deps: Pick<CommandDeps, 'publisher'>, d: DeviceWithState, now: Date): string | undefined {
  if (deps.publisher.unavailable) return deps.publisher.unavailable;
  const conn = connectivity(d.state.lastSeenAt, expectedIntervalAt(d.device, now), now);
  if (conn === 'never') return 'This device has never reported, so it cannot be controlled yet.';
  if (conn === 'offline') return 'Controls are off while the device is offline. Commands are never queued for later.';
  return undefined;
}

async function visibleDevice(deps: Pick<CommandDeps, 'stores'>, user: User, deviceId: string): Promise<DeviceWithState> {
  const d = await deps.stores.devices.get(deviceId);
  const p = toPrincipal(user);
  if (!d || d.device.archivedAt || !can(p, 'view', d.device)) throw new NotFoundError('This device does not exist, or you do not have access to its site.');
  return d;
}

export async function controlInfo(deps: CommandDeps, user: User, deviceId: string): Promise<ControlInfo> {
  const d = await visibleDevice(deps, user, deviceId);
  const now = deps.clock();
  const type = getType(d.device.typeKey);
  if (!type) throw new NotFoundError('Unknown device type.');
  const recent = (await deps.stores.commands.forDevice(d.device.id, 20)).map(toCommandDto);
  const pending = recent.find((c) => c.status === 'sending' || c.status === 'waiting');
  const blocked = blockedReason(deps, d, now);
  const list: CommandAction[] = [...(type.controllable ? (['auto', 'on', 'off'] as const) : []), ...(FEATURES.reboot && d.device.capabilities.reboot ? (['reboot'] as const) : [])];
  const actions: ControlActionInfo[] = list.map((a) => {
    const why = actionCheck(deps, d, type, a, now);
    return { action: a, label: actionLabel(type, a), allowed: !why && !blocked && !pending, ...(why ? { why } : {}) };
  });
  return {
    deviceId: d.device.id, mayControl: can(toPrincipal(user), 'control', d.device), controllable: type.controllable,
    mode: d.device.commandMode, strongWarning: Boolean(type.strongWarning), actions,
    ...(pending ? { pending } : {}), recent, ...(blocked ? { blocked } : {}), timeoutSec: deps.config.commands.timeoutSec,
  };
}

/** POST /devices/:id/commands */
export async function sendCommand(deps: CommandDeps, user: User, deviceId: string, input: SendCommandInput): Promise<CommandDto> {
  if (!FEATURES.control) throw new NotFoundError('Not available.');
  const d = await visibleDevice(deps, user, deviceId);
  if (!can(toPrincipal(user), 'control', d.device)) throw new ForbiddenError('Your role can view this device but cannot control it.');
  const reason = cleanReason(input.reason);
  const type = getType(d.device.typeKey);
  if (!type) throw new NotFoundError('Unknown device type.');
  if (type.strongWarning && input.action !== 'reboot' && !input.acceptWarning) {
    throw new InputError(['Confirm that you have read the warning for this kind of equipment.']);
  }
  await checkPassword(deps, user, input.password, { action: 'Command', deviceId: d.device.id, deviceName: d.device.name, reason });
  return dispatch(deps, user, d, type, input.action, reason);
}

/** Who sends a command that no person pressed: a schedule, a rule, a scheduled reboot. */
export interface SystemActor { id: string; name: string }

/**
 * Sends a command on behalf of a schedule or rule (no password: the person who set it up gave one).
 * Same checks as a person's command: never to an offline device, one at a time. The device's mode
 * does not change, so Manual stays Manual and Auto stays Auto.
 */
export async function systemDispatch(deps: CommandDeps, actor: SystemActor, deviceId: string, action: CommandAction, reason: string, params?: Record<string, unknown>, batchId?: string): Promise<CommandDto> {
  const d = await deps.stores.devices.get(deviceId);
  if (!d || d.device.archivedAt) throw new NotFoundError('This device no longer exists.');
  const type = getType(d.device.typeKey);
  if (!type) throw new NotFoundError('Unknown device type.');
  return dispatch(deps, actor as User, d, type, action, reason, batchId, {
    automatic: action !== 'reboot',
    // keepMode: the device switches its output but stays in Auto.
    params: { ...(action === 'on' || action === 'off' ? { keepMode: true } : {}), ...params },
  });
}

/** Device-level checks, the lock, saving and publishing. Shared by single commands and reboot-many. */
async function dispatch(deps: CommandDeps, user: Pick<User, 'id' | 'name'>, d: DeviceWithState, type: DeviceTypeDef, action: CommandAction, reason: string, batchId?: string, opts: { automatic?: boolean; params?: Record<string, unknown> } = {}): Promise<CommandDto> {
  const now = deps.clock();
  const label = actionLabel(type, action);
  const deny = async (message: string, err: Error) => {
    await deps.stores.audit.append({
      id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, deviceId: d.device.id, deviceName: d.device.name,
      action: action === 'reboot' ? 'Reboot' : 'Command', reason, result: 'denied', detail: `${label}: ${message}`,
    });
    throw err;
  };
  const blocked = blockedReason(deps, d, now);
  if (blocked) return deny(blocked, new ConflictError(blocked));
  const why = actionCheck(deps, d, type, action, now);
  if (why) return deny(why, new ConflictError(why));

  const id = `cmd_${rid()}`;
  const mode = d.device.commandMode;
  const deadline = new Date(now.getTime() + deps.config.commands.timeoutSec * 1000).toISOString();
  const lockUntil = mode === 'json' ? deadline : new Date(now.getTime() + LEGACY_LOCK_MS).toISOString();
  if (!(await deps.stores.commands.lock(d.device.id, id, lockUntil, now.toISOString()))) {
    const m = 'Another command for this device is still waiting for an answer. Wait for it to finish.';
    return deny(m, new ConflictError(m));
  }

  const cmd: Command = {
    id, deviceId: d.device.id, deviceName: d.device.name, deviceSlug: d.device.slug, siteId: d.device.siteId,
    action, actionLabel: label, mode, status: 'sending', reason, userId: user.id, userName: user.name,
    createdAt: now.toISOString(), deadline, ...(batchId ? { batchId } : {}), ...(opts.automatic ? { automatic: true } : {}),
  };
  await deps.stores.commands.put(cmd);
  deps.live.command?.(toCommandDto(cmd));

  const topic = (mode === 'json' ? deps.config.commands.jsonTopic : deps.config.commands.legacyTopic).replace('{slug}', d.device.slug);
  // Legacy firmware takes plain ON / OFF; everything else is JSON with an id and an expiry.
  const payload = mode === 'json' ? JSON.stringify({ commandId: id, action, expiresAt: deadline, ...(opts.params ?? {}) }) : action === 'on' ? 'ON' : 'OFF';
  let final: Command | null;
  try {
    const sent = await deps.publisher.publish(topic, payload);
    const unconfirmed = sent?.unconfirmed ?? (mode === 'json' ? undefined : 'This device’s firmware does not reply, so the console cannot confirm that it acted.');
    final = await deps.stores.commands.transition(id, ['sending'], unconfirmed ? 'sent_unconfirmed' : 'waiting', unconfirmed ? { detail: unconfirmed } : {});
    // No answer will come, so the next command need not wait for one.
    if (mode === 'json' && unconfirmed) await deps.stores.commands.unlock(d.device.id, id);
    // Auto is shown as Sent (scope 1.6); old firmware never replies, so its ON and OFF count once sent.
    if (!opts.automatic && (action === 'auto' || (mode !== 'json' && (action === 'on' || action === 'off')))) await deps.stores.devices.setMode(d.device.id, action as 'auto' | 'on' | 'off', now.toISOString());
  } catch (err) {
    final = await deps.stores.commands.transition(id, ['sending'], 'failed', { detail: `Could not be sent: ${(err as Error).message}. Nothing reached the device.` });
    await deps.stores.commands.unlock(d.device.id, id);
  }
  const result = final ?? (await deps.stores.commands.get(id))!;
  await deps.stores.audit.append({
    id: rid(), at: now.toISOString(), userId: user.id, userName: user.name, deviceId: d.device.id, deviceName: d.device.name,
    action: action === 'reboot' ? 'Reboot' : 'Command', reason, result: result.status === 'failed' ? 'failed' : 'ok',
    detail: `${label}: ${statusWords(result)}${batchId ? ` (group ${batchId})` : ''}`,
  });
  deps.live.command?.(toCommandDto(result));
  if (result.status === 'failed') await tellOutcome(deps, result, false);
  return toCommandDto(result);
}

export function statusWords(c: Pick<Command, 'status' | 'detail'>): string {
  const w: Record<Command['status'], string> = {
    sending: 'Sending', waiting: 'Waiting for device', confirmed: 'Confirmed by device', sent_unconfirmed: 'Sent, not confirmed',
    no_reply: 'No reply', replied_late: 'Device replied late', failed: 'Failed',
  };
  return c.detail && (c.status === 'failed' || c.status === 'replied_late') ? `${w[c.status]} (${c.detail})` : w[c.status];
}

/** An alert that cannot be saved must not undo a command that was sent. */
async function tellOutcome(deps: CommandDeps, c: Command, ok: boolean): Promise<void> {
  await deps.onOutcome?.(c, ok).catch((err: Error) => deps.log?.(`command alert failed: ${err.message}`));
}

/** Topic filter like devices/+/status → the slug from a real topic, or null. */
export function slugFromStatusTopic(filter: string, topic: string): string | null {
  const f = filter.split('/');
  const t = topic.split('/');
  if (f.length !== t.length) return null;
  let slug: string | null = null;
  for (let i = 0; i < f.length; i++) {
    if (f[i] === '+') slug = t[i] ?? null;
    else if (f[i] !== t[i]) return null;
  }
  return slug;
}

/** A device's reply on its status topic. Only the device a command was sent to can answer it. */
export async function handleStatusMessage(deps: CommandDeps, topic: string, payload: Uint8Array | string): Promise<'confirmed' | 'failed' | 'late' | 'ignored'> {
  const slug = slugFromStatusTopic(deps.config.commands.statusFilter, topic);
  if (!slug) return 'ignored';
  let body: { commandId?: unknown; result?: unknown };
  try {
    body = JSON.parse(typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8')) as typeof body;
  } catch {
    return 'ignored';
  }
  if (typeof body.commandId !== 'string' || body.commandId.length > 64) return 'ignored';
  const cmd = await deps.stores.commands.get(body.commandId);
  if (!cmd || cmd.deviceSlug !== slug) return 'ignored';
  const now = deps.clock().toISOString();
  const result = typeof body.result === 'string' ? body.result.slice(0, 40).replace(/[^\w -]/g, '') : 'unknown';
  const ok = result === 'ok';
  let next = await deps.stores.commands.transition(cmd.id, ['waiting', 'sending'], ok ? 'confirmed' : 'failed', {
    repliedAt: now, ...(ok ? {} : { detail: result === 'expired' ? 'The device received it too late and did not act' : `The device answered "${result}" and did not act` }),
  });
  let outcome: 'confirmed' | 'failed' | 'late' = ok ? 'confirmed' : 'failed';
  if (!next) {
    next = await deps.stores.commands.transition(cmd.id, ['no_reply'], 'replied_late', { repliedAt: now, detail: ok ? 'it reported that it acted' : `it answered "${result}"` });
    if (!next) return 'ignored';
    outcome = 'late';
  }
  await deps.stores.commands.unlock(cmd.deviceId, cmd.id);
  if (outcome !== 'failed' && !cmd.automatic && (cmd.action === 'on' || cmd.action === 'off')) await deps.stores.devices.setMode(cmd.deviceId, cmd.action, now);
  await deps.stores.audit.append({
    id: rid(), at: now, userId: cmd.userId, userName: cmd.userName, deviceId: cmd.deviceId, deviceName: cmd.deviceName,
    action: cmd.action === 'reboot' ? 'Reboot result' : 'Command result', reason: cmd.reason, result: outcome === 'failed' ? 'failed' : 'ok',
    detail: `${cmd.actionLabel}: ${statusWords(next)}`,
  });
  deps.live.command?.(toCommandDto(next));
  await tellOutcome(deps, next, ok);
  return outcome;
}

/** Marks commands that ran out of time as "No reply". Runs every second locally (EventBridge in AWS). */
export async function sweepCommands(deps: CommandDeps): Promise<number> {
  const now = deps.clock().toISOString();
  const due = await deps.stores.commands.overdue(now);
  let n = 0;
  for (const c of due) {
    const next = await deps.stores.commands.transition(c.id, ['waiting', 'sending'], 'no_reply', {
      detail: `No answer within ${deps.config.commands.timeoutSec} seconds. The device may or may not have acted; check its readings.`,
    });
    if (!next) continue;
    n++;
    await deps.stores.commands.unlock(c.deviceId, c.id);
    await deps.stores.audit.append({
      id: rid(), at: now, userId: c.userId, userName: c.userName, deviceId: c.deviceId, deviceName: c.deviceName,
      action: c.action === 'reboot' ? 'Reboot result' : 'Command result', reason: c.reason, result: 'failed', detail: `${c.actionLabel}: No reply`,
    });
    deps.live.command?.(toCommandDto(next));
    await tellOutcome(deps, next, false);
  }
  return n;
}

/** Devices one "Reboot all" would reach for this person: theirs, online, reboot-capable, not busy. */
export async function rebootCandidates(deps: CommandDeps, user: User, siteId?: string): Promise<DeviceWithState[]> {
  const p = toPrincipal(user);
  const now = deps.clock();
  if (!can(p, 'bulkCommands')) return [];
  const { devices } = await visibleDevicesWithSites(deps.stores, p);
  return devices.map((x) => x.device).filter((d) => (!siteId || d.device.siteId === siteId) && can(p, 'bulkCommands', d.device)).filter((d) => {
    const type = getType(d.device.typeKey);
    return !d.device.archivedAt && type && !blockedReason(deps, d, now) && !actionCheck(deps, d, type, 'reboot', now);
  }).sort((a, b) => a.device.name.localeCompare(b.device.name));
}

/**
 * Reboot many: the person types the number of devices to confirm. Runs in batches of 10 with a
 * pause, so a whole site never restarts at once. Each device gets its own command and audit entry.
 */
export async function rebootMany(deps: CommandDeps, user: User, input: RebootManyInput, opts: { confirm?: Confirmation; only?: string[] } = {}): Promise<RebootManyResult> {
  if (!FEATURES.reboot) throw new NotFoundError('Not available.');
  if (!can(toPrincipal(user), 'bulkCommands')) throw new ForbiddenError('Your role cannot reboot many devices at once.');
  const c = opts.confirm ?? { password: input.password, reason: input.reason };
  if (!(c instanceof ApprovedConfirmation)) cleanReason(c.reason);
  // After an approval: the devices the approver saw, those of them that can be rebooted now.
  const list = (await rebootCandidates(deps, user, input.siteId)).filter((d) => !opts.only || opts.only.includes(d.device.id));
  if (list.length === 0) throw new InputError(['No device can be rebooted right now: none is online with remote reboot set up.']);
  if (!opts.only && input.confirmCount !== list.length) throw new InputError([`Type ${list.length}, the number of devices that will restart, to confirm.`]);
  const reason = await confirmed(deps, user.id, c, { action: 'Reboot many' }, 'Nothing was sent.');
  const batchId = `rb_${rid()}`;
  await deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: user.id, userName: user.name, action: 'Reboot many', reason, result: 'ok',
    detail: `${list.length} devices in ${Math.ceil(list.length / REBOOT_BATCH.size)} batches (group ${batchId})`,
  });
  void (async () => {
    for (let i = 0; i < list.length; i += REBOOT_BATCH.size) {
      if (i > 0) await new Promise((r) => setTimeout(r, REBOOT_BATCH.pauseMs));
      await Promise.all(list.slice(i, i + REBOOT_BATCH.size).map(async (d) => {
        // Re-read: the device may have gone offline or got a command since the list was made.
        const fresh = await deps.stores.devices.get(d.device.id);
        const type = fresh && getType(fresh.device.typeKey);
        if (!fresh || !type) return;
        await dispatch(deps, user, fresh, type, 'reboot', reason, batchId).catch((err: Error) => deps.log?.(`reboot ${d.device.slug} skipped: ${err.message}`));
      }));
    }
  })();
  return { requested: list.length, batches: Math.ceil(list.length / REBOOT_BATCH.size) };
}
