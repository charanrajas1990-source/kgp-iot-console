/**
 * Scope 1.7–1.10: schedules (weekly, sunrise/sunset with a shift, exceptions, calendar), scheduled
 * reboots with cancel, live and idle reporting speeds, Live view, and automation rules with history.
 *
 * Rules and schedules act only on devices in Auto mode: Manual stays Manual (scope 1.6).
 * Commands they send go through the same checks as a person's: never to an offline device, never
 * queued, one at a time per device.
 */
import { randomBytes } from 'node:crypto';
import {
  addDays, inPeriod, periodProblems, periodText, can, connectivity, currentInterval, devicePlan, DEVICE_TYPES, deviceAllowed, eventsOn, expectedIntervalAt, FAMILY_INTERVALS, FAMILY_LABELS, getMetric,
  getType, intervalPlanProblems, istClock, istDate, ROLES, scheduleSummary, secondsText, timeSpecProblems, TYPE_FAMILY,
  type AutoRuleDto, type AutoRuleShape, type CalendarDay, type Confirmation, type IntervalPlan, type Principal, type RuleRunDto,
  type ScheduledRebootDto, type ScheduleEvent, type ScheduleListDto, type ScheduleShape, type TypeIntervalDto,
} from '@kgp/shared';
import type { Config } from '../config.ts';
import type { Channel } from '../notify/notifier.ts';
import type { AutoRule, Schedule, ScheduledReboot } from '../store/automation.ts';
import type { Device, DeviceWithState, Site } from '../store/devices.ts';
import type { User } from '../store/users.ts';
import { endRuleAlert, raiseRuleAlert, type AlertDeps } from './alerts.ts';
import { toPrincipal } from './auth.ts';
import { statusWords, systemDispatch, type CommandDeps } from './commands.ts';
import { confirmed } from './confirm.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { visibleDevicesWithSites } from './fleet.ts';

export type AutomationDeps = CommandDeps & { email: Channel; config: Pick<Config, 'commands' | 'webOrigin'> };

const rid = () => randomBytes(9).toString('base64url');
/** hh:mm in IST. */
const hhmm = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16);
const SAFE_TEXT = /^[^<>\u0000-\u001f]*$/;

async function confirmChange(deps: Pick<AutomationDeps, 'stores' | 'clock'>, user: User, c: Confirmation | undefined, action: string): Promise<string> {
  return confirmed(deps, user.id, c, { action });
}

async function audit(deps: Pick<AutomationDeps, 'stores' | 'clock'>, user: { id: string; name: string }, action: string, detail: string, reason?: string, d?: { id: string; name: string }, result: 'ok' | 'denied' | 'failed' = 'ok') {
  await deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: user.id, userName: user.name, action, result, detail: detail.slice(0, 500),
    ...(reason ? { reason } : {}), ...(d ? { deviceId: d.id, deviceName: d.name } : {}),
  });
}

async function mapLimit<T>(items: T[], n: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]!);
  }));
}

const isAuto = (d: DeviceWithState) => (d.state.mode ?? 'auto') === 'auto';
const isOnline = (d: DeviceWithState, now: Date) => connectivity(d.state.lastSeenAt, expectedIntervalAt(d.device, now), now) === 'online';

function position(d: Device, site?: Site): { lat: number; lng: number } | undefined {
  if (d.lat !== undefined && d.lng !== undefined) return { lat: d.lat, lng: d.lng };
  if (site?.lat !== undefined && site.lng !== undefined) return { lat: site.lat, lng: site.lng };
  return undefined;
}

async function allDevices(deps: Pick<AutomationDeps, 'stores'>): Promise<{ device: DeviceWithState; site: Site }[]> {
  const sites = await deps.stores.sites.list();
  const lists = await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)));
  return lists.flatMap((l, i) => l.filter((d) => !d.device.archivedAt).map((d) => ({ device: d, site: sites[i]! })));
}

// ================================================================ schedules

/** Whether a schedule reaches a device: target match, a controllable type, and the vendor's own devices. */
export function scheduleReaches(s: Pick<Schedule, 'target' | 'vendor'>, d: Device): boolean {
  if (!getType(d.typeKey)?.controllable || d.archivedAt) return false;
  if (s.vendor && (d.vendor ?? '').toLowerCase() !== s.vendor.toLowerCase()) return false;
  const t = s.target;
  if (t.kind === 'device') return t.deviceId === d.id;
  if (t.kind === 'type') return t.typeKey === d.typeKey && (!t.siteId || t.siteId === d.siteId);
  return t.siteId === d.siteId;
}

const specificity = (s: Schedule) => (s.target.kind === 'device' ? 3 : s.target.kind === 'type' ? (s.target.siteId ? 2 : 1) : 0);

/** The schedule a device follows: the most specific enabled one (device, then type at a location, type, location). */
export function scheduleFor(list: Schedule[], d: Device, date: string): Schedule | undefined {
  // Outside its period a schedule steps back, so a device with times for one week returns to its group's schedule.
  return list.filter((s) => s.enabled && inPeriod(s, date) && scheduleReaches(s, d)).sort((a, b) => specificity(b) - specificity(a) || a.createdAt.localeCompare(b.createdAt))[0];
}

/**
 * What happens to a device on one date. Each evening belongs to the schedule in force that day, also its OFF on the
 * next morning, so the last night of a period still ends properly.
 */
export function switchesOn(list: Schedule[], d: Device, site: Site | undefined, date: string): (ScheduleEvent & { s: Schedule })[] {
  return [addDays(date, -1), date].flatMap((day) => {
    const s = scheduleFor(list, d, day);
    return s ? eventsOn(s, date, position(d, site)).filter((e) => e.day === day).map((e) => ({ ...e, s })) : [];
  }).sort((a, b) => a.at.getTime() - b.at.getTime());
}

/** "ON 5:48 PM, OFF 6:24 AM" for today at that device's place. */
export function scheduleTextFor(s: Schedule, d: Device, site: Site | undefined, now: Date): string {
  return withPeriod(s, scheduleSummary(s, istDate(now), position(d, site)));
}
const withPeriod = (s: Schedule, text: string) => [text, periodText(s)].filter(Boolean).join(', ');

function targetText(s: Pick<Schedule, 'target'>, sites: Map<string, string>, devices: Map<string, string>): string {
  const t = s.target;
  if (t.kind === 'device') return devices.get(t.deviceId) ?? 'A removed device';
  if (t.kind === 'type') return `${getType(t.typeKey)?.label ?? t.typeKey}${t.siteId ? ` at ${sites.get(t.siteId) ?? 'a removed location'}` : ' at every location'}`;
  return `Every controllable device at ${sites.get(t.siteId) ?? 'a removed location'}`;
}

function scheduleProblems(s: ScheduleShape, today: string): string[] {
  const e: string[] = [];
  const name = s.name?.trim() ?? '';
  if (name.length < 2 || name.length > 80 || !SAFE_TEXT.test(name)) e.push('Give the schedule a name of 2 to 80 characters, without < or >.');
  if (!Array.isArray(s.days) || s.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) e.push('Choose the days.');
  else if (!s.days.length) e.push('Choose at least one day.');
  e.push(...timeSpecProblems(s.on, 'ON'), ...timeSpecProblems(s.off, 'OFF'));
  if (!e.length && s.on.kind === 'fixed' && s.off.kind === 'fixed' && s.on.time === s.off.time) e.push('ON and OFF cannot be at the same time.');
  e.push(...periodProblems(s, today));
  if (!Array.isArray(s.exceptions) || s.exceptions.length > 60) e.push('At most 60 exception dates.');
  else {
    const seen = new Set<string>();
    for (const x of s.exceptions) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(x.date) || Number.isNaN(Date.parse(x.date))) { e.push('Write exception dates as yyyy-mm-dd.'); break; }
      if (seen.has(x.date)) { e.push(`${x.date} is listed twice.`); break; }
      seen.add(x.date);
      if (Boolean(x.on) !== Boolean(x.off)) { e.push(`For ${x.date}, give both ON and OFF times, or neither (no switching that day).`); break; }
      if (x.on) e.push(...timeSpecProblems(x.on, `ON on ${x.date}`), ...timeSpecProblems(x.off, `OFF on ${x.date}`));
      if (x.note !== undefined && (x.note.length > 80 || !SAFE_TEXT.test(x.note))) { e.push('Keep exception notes to 80 characters, without < or >.'); break; }
    }
  }
  return e;
}

/** Whether this person may see a schedule: Admin all; others when it reaches a device they see. */
function maySee(p: Principal, s: Schedule, reached: Device[]): boolean {
  if (p.role === 'Admin') return true;
  if (p.role === 'Vendor' && s.vendor && s.vendor.toLowerCase() === (p.vendor ?? '').toLowerCase()) return true;
  return reached.some((d) => deviceAllowed(p, d));
}

export async function listSchedules(deps: Pick<AutomationDeps, 'stores' | 'clock'>, user: User): Promise<ScheduleListDto> {
  const p = toPrincipal(user);
  const now = deps.clock();
  const [list, devs] = await Promise.all([deps.stores.schedules.list(), allDevices(deps)]);
  const siteNames = new Map((await deps.stores.sites.list()).map((s) => [s.id, s.name]));
  const devNames = new Map(devs.map((d) => [d.device.device.id, d.device.device.name]));
  const out: ScheduleListDto['schedules'] = [];
  for (const s of list.sort((a, b) => a.name.localeCompare(b.name))) {
    const reached = devs.filter((d) => scheduleReaches(s, d.device.device));
    if (!maySee(p, s, reached.map((r) => r.device.device))) continue;
    const visible = p.role === 'Admin' ? reached : reached.filter((r) => deviceAllowed(p, r.device.device));
    const first = visible[0];
    out.push({
      id: s.id, name: s.name, target: s.target, days: s.days, on: s.on, off: s.off, exceptions: s.exceptions, enabled: s.enabled, ...(s.from ? { from: s.from } : {}), ...(s.until ? { until: s.until } : {}),
      targetText: targetText(s, siteNames, devNames), deviceCount: visible.length, ...(s.vendor ? { vendor: s.vendor } : {}),
      updatedAt: s.updatedAt, updatedByName: s.updatedByName,
      todayText: scheduleSummary(s, istDate(now), first ? position(first.device.device, first.site) : undefined),
    });
  }
  return { schedules: out, mayEdit: can(p, 'editSchedules') };
}

async function checkTarget(deps: Pick<AutomationDeps, 'stores'>, p: Principal, s: ScheduleShape): Promise<void> {
  const t = s.target;
  if (!t || typeof t !== 'object') throw new InputError(['Choose what the schedule switches.']);
  if (t.kind === 'device') {
    const d = await deps.stores.devices.getMeta(t.deviceId);
    if (!d || d.archivedAt || !deviceAllowed(p, d)) throw new InputError(['Choose a device you look after.']);
    if (!getType(d.typeKey)?.controllable) throw new InputError(['This device reports readings only; a schedule cannot switch it.']);
    return;
  }
  if (t.kind === 'type') {
    const type = getType(t.typeKey);
    if (!type) throw new InputError(['Choose a device type.']);
    if (!type.controllable) throw new InputError([`${type.label} reports readings only; a schedule cannot switch it.`]);
    if (t.siteId && !(await deps.stores.sites.get(t.siteId))) throw new InputError(['Choose a location.']);
    if (t.siteId && p.role !== 'Vendor' && !can(p, 'editSchedules', t.siteId)) throw new InputError(['Choose a location you look after.']);
    if (!t.siteId && p.role !== 'Vendor' && p.siteIds !== '*') throw new InputError(['Choose one of your locations.']);
    return;
  }
  if (t.kind === 'site') {
    if (!(await deps.stores.sites.get(t.siteId))) throw new InputError(['Choose a location.']);
    if (p.role !== 'Vendor' && !can(p, 'editSchedules', t.siteId)) throw new InputError(['Choose a location you look after.']);
    return;
  }
  throw new InputError(['Choose what the schedule switches.']);
}

/** Create (no id) or change a schedule. Password and reason; then today's times go to each device. */
export async function saveSchedule(deps: AutomationDeps, user: User, id: string | undefined, input: ScheduleShape & { confirm?: Confirmation }): Promise<{ id: string; sentTo: number; notSent: number }> {
  const p = toPrincipal(user);
  if (!can(p, 'editSchedules')) throw new ForbiddenError('Your role can view schedules but not change them.');
  const prev = id ? await deps.stores.schedules.get(id) : null;
  if (id && !prev) throw new NotFoundError('This schedule does not exist.');
  if (prev && p.role === 'Vendor' && (prev.vendor ?? '').toLowerCase() !== (p.vendor ?? '').toLowerCase()) throw new ForbiddenError('A Vendor can change only its own company\'s schedules.');
  const errors = scheduleProblems(input, istDate(deps.clock()));
  if (errors.length) throw new InputError(errors);
  await checkTarget(deps, p, input);
  const reason = await confirmChange(deps, user, input.confirm, id ? 'Schedule changed' : 'Schedule added');
  const now = deps.clock().toISOString();
  const s: Schedule = {
    id: prev?.id ?? `sch_${rid()}`, name: input.name.trim(), target: input.target, days: [...new Set(input.days)].sort(), on: input.on, off: input.off,
    exceptions: input.exceptions.map((x) => ({ date: x.date, ...(x.on && x.off ? { on: x.on, off: x.off } : {}), ...(x.note?.trim() ? { note: x.note.trim() } : {}) })).sort((a, b) => a.date.localeCompare(b.date)),
    enabled: input.enabled, ...(input.from ? { from: input.from } : {}), ...(input.until ? { until: input.until } : {}), ...(p.role === 'Vendor' ? { vendor: p.vendor } : prev?.vendor ? { vendor: prev.vendor } : {}),
    createdAt: prev?.createdAt ?? now, createdById: prev?.createdById ?? user.id, updatedAt: now, updatedById: user.id, updatedByName: user.name,
  };
  const before = await deps.stores.schedules.list();
  await deps.stores.schedules.put(s);
  const sites = new Map((await deps.stores.sites.list()).map((x) => [x.id, x.name]));
  await audit(deps, user, id ? 'Schedule changed' : 'Schedule added', `${s.name}: ${targetText(s, sites, new Map())}, ${withPeriod(s, scheduleSummary(s))}${s.enabled ? '' : ' (switched off)'}`, reason);
  const r = await pushSchedule(deps, s.id, before, user);
  return { id: s.id, ...r };
}

export async function deleteSchedule(deps: AutomationDeps, user: User, id: string, c: Confirmation | undefined): Promise<void> {
  const p = toPrincipal(user);
  if (!can(p, 'editSchedules')) throw new ForbiddenError('Your role can view schedules but not change them.');
  const s = await deps.stores.schedules.get(id);
  if (!s) throw new NotFoundError('This schedule does not exist.');
  if (p.role === 'Vendor' && (s.vendor ?? '').toLowerCase() !== (p.vendor ?? '').toLowerCase()) throw new ForbiddenError('A Vendor can change only its own company\'s schedules.');
  const reason = await confirmChange(deps, user, c, 'Schedule deleted');
  const before = await deps.stores.schedules.list();
  await deps.stores.schedules.delete(id);
  await audit(deps, user, 'Schedule deleted', s.name, reason);
  // Devices keep the last times for when the link is down: they must forget these.
  await pushSchedule(deps, id, before, user);
}

/**
 * "Schedules are stored in the console and also sent to the device" (scope 1.8): each online device
 * with reply firmware gets today's ON and OFF times, to follow if it loses its connection.
 */
async function pushSchedule(deps: AutomationDeps, id: string, before: Schedule[], user: User): Promise<{ sentTo: number; notSent: number }> {
  const now = deps.clock();
  const today = istDate(now);
  const all = await deps.stores.schedules.list();
  // Everyone it applies to today, and everyone it applied to until this change.
  const devs = (await allDevices(deps)).filter((d) => [all, before].some((l) => scheduleFor(l, d.device.device, today)?.id === id));
  let sentTo = 0;
  await mapLimit(devs, 8, async ({ device: d, site }) => {
    if (d.device.commandMode !== 'json' || !isOnline(d, now)) return;
    if (await sendTimes(deps, all, d, site, user)) sentTo++;
  });
  return { sentTo, notSent: devs.length - sentTo };
}

/** Today's ON and OFF times to one device. False when it is busy or offline; the console still runs the schedule itself. */
async function sendTimes(deps: AutomationDeps, list: Schedule[], d: DeviceWithState, site: Site, actor: { id: string; name: string }): Promise<boolean> {
  if (deps.publisher.cannot?.(d.device.slug, 'schedule')) return false;
  const today = istDate(deps.clock());
  const ev = switchesOn(list, d.device, site, today);
  const name = ev.at(-1)?.s.name;
  const on = ev.find((e) => e.action === 'on');
  const off = ev.find((e) => e.action === 'off');
  try {
    const cmd = await systemDispatch(deps, { id: actor.id, name: actor.name }, d.device.id, 'schedule', (name ? `Times of schedule "${name}"` : 'No schedule today').slice(0, 200),
      { date: today, ...(on ? { on: hhmm(on.at) } : {}), ...(off ? { off: hhmm(off.at) } : {}) });
    return cmd.status !== 'failed';
  } catch {
    return false;
  }
}

const pushedToday = new Set<string>();

/** Once a day each device that follows a schedule gets that day's times (sunset moves a little every day). */
export async function runDailySchedulePush(deps: AutomationDeps): Promise<number> {
  const now = deps.clock();
  const list = (await deps.stores.schedules.list()).filter((s) => s.enabled);
  if (!list.length) return 0;
  const today = istDate(now);
  let sent = 0;
  await mapLimit(await allDevices(deps), 8, async ({ device: d, site }) => {
    // Also for two days after a period: first the OFF of its last night, then nothing, so that the device forgets the times.
    const s = [0, -1, -2].map((n) => scheduleFor(list, d.device, addDays(today, n))).find(Boolean);
    if (!s || d.device.commandMode !== 'json' || !isAuto(d) || !isOnline(d, now)) return;
    const key = `day#${d.device.id}#${today}`;
    if (pushedToday.has(`${s.id}${key}`)) return;
    if (await deps.stores.schedules.claimEvent(s.id, key)) {
      if (await sendTimes(deps, list, d, site, { id: `schedule:${s.id}`, name: `Schedule: ${s.name}` })) sent++;
      else { await deps.stores.schedules.releaseEvent(s.id, key); return; }
    }
    if (pushedToday.size > 20_000) pushedToday.clear();
    pushedToday.add(`${s.id}${key}`);
  });
  return sent;
}

/** A month of what is scheduled, for the calendar (scope 1.8). */
export async function scheduleCalendar(deps: Pick<AutomationDeps, 'stores' | 'clock'>, user: User, month: string): Promise<CalendarDay[]> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new InputError(['Choose a month as yyyy-mm.']);
  const p = toPrincipal(user);
  const [list, devs] = await Promise.all([deps.stores.schedules.list(), allDevices(deps)]);
  const shown = list.filter((s) => s.enabled).map((s) => {
    const reached = devs.filter((d) => scheduleReaches(s, d.device.device));
    return { s, reached, see: maySee(p, s, reached.map((r) => r.device.device)) };
  }).filter((x) => x.see);
  const days: CalendarDay[] = [];
  for (let date = `${month}-01`; date.startsWith(month); date = addDays(date, 1)) {
    const items: CalendarDay['items'] = [];
    for (const { s, reached } of shown) {
      const first = reached[0];
      const pos = first ? position(first.device.device, first.site) : undefined;
      const ex = s.exceptions.find((x) => x.date === date);
      const ev = eventsOn(s, date, pos);
      if (!ev.length && !ex) continue;
      const text = ev.map((e) => `${e.action.toUpperCase()} ${istClock(e.at)}`).join(', ') || 'No switching';
      items.push({ scheduleId: s.id, name: s.name, text, ...(ex ? { exception: ex.note ?? (ex.on ? 'Different times' : 'Skipped') } : {}) });
    }
    days.push({ date, items });
  }
  return days;
}

/** How far back a missed moment is still acted on (a restart, a slow tick). */
const SCHEDULE_GRACE_MS = 10 * 60_000;

/** Runs with the tick: switches devices in Auto at their schedule's ON and OFF moments. */
export async function runSchedules(deps: AutomationDeps): Promise<number> {
  const now = deps.clock();
  const list = (await deps.stores.schedules.list()).filter((s) => s.enabled);
  if (!list.length) return 0;
  const devs = await allDevices(deps);
  let sent = 0;
  await mapLimit(devs, 8, async ({ device: d, site }) => {
    const today = istDate(now);
    const past = [...switchesOn(list, d.device, site, today), ...switchesOn(list, d.device, site, addDays(today, -1))]
      .filter((e) => e.at.getTime() <= now.getTime()).sort((a, b) => b.at.getTime() - a.at.getTime());
    const e = past[0];
    if (!e) return;
    const s = e.s;
    const recent = (t: number) => t <= now.getTime() && t > now.getTime() - SCHEDULE_GRACE_MS;
    // A schedule saved just after its own time waits for the next one: saving never switches anything.
    const due = recent(e.at.getTime()) && e.at.getTime() >= Date.parse(s.updatedAt);
    // A person who puts a device in Auto in the middle of its ON time expects it to be ON: once, right after.
    const chosen = isAuto(d) && d.state.modeAt ? Date.parse(d.state.modeAt) : NaN;
    const catchUp = !due && recent(chosen) && chosen > e.at.getTime();
    if (!due && !catchUp) return;
    const key = catchUp ? `${d.device.id}#auto#${d.state.modeAt}` : `${d.device.id}#${e.at.toISOString()}`;
    if (!(await deps.stores.schedules.claimEvent(s.id, key))) return;
    if (!isAuto(d)) return; // Manual stays Manual
    const actor = { id: `schedule:${s.id}`, name: `Schedule: ${s.name}` };
    try {
      await systemDispatch(deps, actor, d.device.id, e.action, `Schedule "${s.name}": ${catchUp ? `${e.action.toUpperCase()} since` : `${e.action.toUpperCase()} at`} ${hhmm(e.at)}`);
      sent++;
    } catch (err) {
      // Busy with another command: try again at the next tick, while the moment is still recent.
      if (isOnline(d, now)) await deps.stores.schedules.releaseEvent(s.id, key);
      deps.log?.(`schedule ${s.id} → ${d.device.slug}: ${(err as Error).message}`);
    }
  });
  return sent;
}

// ================================================================ scheduled reboots

function rebootTarget(r: Pick<ScheduledReboot, 'deviceId' | 'siteId' | 'typeKey'>, sites: Map<string, string>, devices: Map<string, string>): string {
  if (r.deviceId) return devices.get(r.deviceId) ?? 'A removed device';
  const type = r.typeKey ? `${getType(r.typeKey)?.label ?? r.typeKey} devices` : 'All devices';
  return `${type}${r.siteId ? ` at ${sites.get(r.siteId) ?? 'a removed location'}` : ''}`;
}

function rebootReaches(r: Pick<ScheduledReboot, 'deviceId' | 'siteId' | 'typeKey' | 'vendor'>, d: Device): boolean {
  if (d.archivedAt || !d.capabilities.reboot || d.commandMode !== 'json') return false;
  if (r.vendor && (d.vendor ?? '').toLowerCase() !== r.vendor.toLowerCase()) return false;
  if (r.deviceId) return d.id === r.deviceId;
  return (!r.siteId || r.siteId === d.siteId) && (!r.typeKey || r.typeKey === d.typeKey);
}

export async function listScheduledReboots(deps: Pick<AutomationDeps, 'stores'>, user: User): Promise<ScheduledRebootDto[]> {
  const p = toPrincipal(user);
  const [list, devs] = await Promise.all([deps.stores.reboots.list(), allDevices(deps)]);
  const sites = new Map((await deps.stores.sites.list()).map((s) => [s.id, s.name]));
  const names = new Map(devs.map((d) => [d.device.device.id, d.device.device.name]));
  return list
    .filter((r) => p.role === 'Admin' || r.createdById === user.id || devs.some((d) => rebootReaches(r, d.device.device) && deviceAllowed(p, d.device.device)))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 100)
    .map((r) => ({
      id: r.id, targetText: rebootTarget(r, sites, names), ...(r.deviceId ? { deviceId: r.deviceId } : {}), ...(r.siteId ? { siteId: r.siteId } : {}),
      ...(r.typeKey ? { typeKey: r.typeKey } : {}), at: r.at, reason: r.reason, status: r.status, createdByName: r.createdByName, createdAt: r.createdAt,
      ...(r.doneAt ? { doneAt: r.doneAt } : {}), ...(r.result ? { result: r.result } : {}), ...(r.cancelledByName ? { cancelledByName: r.cancelledByName } : {}),
    }));
}

/** Reboot at a chosen time (scope 1.7). One device needs `reboot`; a group needs `bulkCommands`. */
export async function scheduleReboot(deps: AutomationDeps, user: User, input: { deviceId?: string; siteId?: string; typeKey?: string; at: string; confirm?: Confirmation }): Promise<ScheduledRebootDto> {
  const p = toPrincipal(user);
  const now = deps.clock();
  const at = Date.parse(input.at);
  if (Number.isNaN(at)) throw new InputError(['Choose a date and time.']);
  if (at < now.getTime() + 60_000) throw new InputError(['Choose a time at least one minute from now.']);
  if (at > now.getTime() + 90 * 86_400_000) throw new InputError(['Choose a time within the next 90 days.']);
  const r0 = { deviceId: input.deviceId, siteId: input.siteId, typeKey: input.typeKey, ...(p.role === 'Vendor' ? { vendor: p.vendor } : {}) };
  if (input.deviceId) {
    const d = await deps.stores.devices.getMeta(input.deviceId);
    if (!d || d.archivedAt || !deviceAllowed(p, d)) throw new NotFoundError('This device does not exist, or you do not have access to it.');
    if (!can(p, 'reboot', d)) throw new ForbiddenError('Your role cannot reboot devices.');
    if (!rebootReaches({}, d)) throw new InputError(['This device is not set up for remote reboot (it needs reply firmware and the reboot option).']);
  } else {
    if (!can(p, 'bulkCommands')) throw new ForbiddenError('Only an Admin or a Vendor can schedule a reboot of many devices.');
    if (input.siteId && p.role !== 'Vendor' && !can(p, 'bulkCommands', input.siteId)) throw new InputError(['Choose a location you look after.']);
    if (!input.siteId && p.role !== 'Vendor' && p.siteIds !== '*') throw new InputError(['Choose one of your locations.']);
    if (input.typeKey && !getType(input.typeKey)) throw new InputError(['Choose a device type.']);
    const count = (await allDevices(deps)).filter((d) => rebootReaches(r0, d.device.device) && deviceAllowed(p, d.device.device)).length;
    if (!count) throw new InputError(['No device matches: none of them can be rebooted remotely.']);
  }
  const reason = await confirmChange(deps, user, input.confirm, 'Reboot scheduled');
  const r: ScheduledReboot = {
    id: `rbs_${rid()}`, ...(input.deviceId ? { deviceId: input.deviceId } : {}), ...(input.siteId ? { siteId: input.siteId } : {}),
    ...(input.typeKey ? { typeKey: input.typeKey } : {}), ...(r0.vendor ? { vendor: r0.vendor } : {}),
    at: new Date(at).toISOString(), reason, status: 'pending', createdAt: now.toISOString(), createdById: user.id, createdByName: user.name,
  };
  await deps.stores.reboots.put(r);
  const sites = new Map((await deps.stores.sites.list()).map((s) => [s.id, s.name]));
  const dev = input.deviceId ? await deps.stores.devices.getMeta(input.deviceId) : null;
  await audit(deps, user, 'Reboot scheduled', `${rebootTarget(r, sites, new Map(dev ? [[dev.id, dev.name]] : []))} at ${r.at}`, reason, dev ?? undefined);
  return (await listScheduledReboots(deps, user)).find((x) => x.id === r.id)!;
}

export async function cancelScheduledReboot(deps: AutomationDeps, user: User, id: string, c: Confirmation | undefined): Promise<void> {
  const p = toPrincipal(user);
  const r = await deps.stores.reboots.get(id);
  if (!r) throw new NotFoundError('This scheduled reboot does not exist.');
  const mine = r.createdById === user.id;
  if (!mine && p.role !== 'Admin' && !(p.role === 'Vendor' && r.vendor && r.vendor.toLowerCase() === (p.vendor ?? '').toLowerCase())) {
    throw new ForbiddenError('Only the person who scheduled it, their Vendor or an Admin can cancel it.');
  }
  if (r.status !== 'pending') throw new ConflictError('This reboot has already run or was cancelled.');
  const reason = await confirmChange(deps, user, c, 'Scheduled reboot cancelled');
  if (!(await deps.stores.reboots.finish(id, 'cancelled', { at: deps.clock().toISOString(), byName: user.name }))) {
    throw new ConflictError('Too late: this reboot has just started.');
  }
  await audit(deps, user, 'Scheduled reboot cancelled', `Was due at ${r.at}`, reason);
}

/** Runs with the tick: starts reboots whose time has come, 10 devices at a time. */
export async function runScheduledReboots(deps: AutomationDeps): Promise<number> {
  const now = deps.clock();
  const due = (await deps.stores.reboots.list()).filter((r) => r.status === 'pending' && Date.parse(r.at) <= now.getTime());
  let started = 0;
  for (const r of due) {
    if (!(await deps.stores.reboots.finish(r.id, 'done', { at: now.toISOString(), result: 'Started' }))) continue;
    const creator = await deps.stores.users.get(r.createdById);
    if (!creator || creator.disabledAt) {
      await deps.stores.reboots.put({ ...r, status: 'done', doneAt: now.toISOString(), result: 'Not run: the account that scheduled it is no longer active.' });
      continue;
    }
    const devs = (await allDevices(deps)).filter((d) => rebootReaches(r, d.device.device) && can(toPrincipal(creator), 'reboot', d.device.device));
    let sent = 0;
    let skipped = 0;
    const actor = { id: r.createdById, name: `${r.createdByName} (scheduled)` };
    for (let i = 0; i < devs.length; i += 10) {
      await Promise.all(devs.slice(i, i + 10).map(async ({ device: d }) => {
        try {
          await systemDispatch(deps, actor, d.device.id, 'reboot', r.reason, undefined, r.id);
          sent++;
        } catch { skipped++; }
      }));
    }
    const result = `Sent to ${sent} device${sent === 1 ? '' : 's'}${skipped ? `; ${skipped} not sent (offline or busy)` : ''}.`;
    await deps.stores.reboots.put({ ...r, status: 'done', doneAt: now.toISOString(), result });
    started++;
  }
  return started;
}

// ================================================================ reporting speeds

export function typePlan(typeIntervals: Record<string, IntervalPlan> | undefined, typeKey: string): IntervalPlan {
  return typeIntervals?.[typeKey] ?? FAMILY_INTERVALS[TYPE_FAMILY[typeKey] ?? 'gateways'];
}

export async function listTypeIntervals(deps: Pick<AutomationDeps, 'stores'>): Promise<TypeIntervalDto[]> {
  const [settings, devs] = await Promise.all([deps.stores.settings.get(), allDevices(deps)]);
  return Object.values(DEVICE_TYPES).map((t) => ({
    typeKey: t.key, label: t.label, family: FAMILY_LABELS[TYPE_FAMILY[t.key] ?? 'gateways'],
    plan: typePlan(settings.typeIntervals, t.key), changed: Boolean(settings.typeIntervals?.[t.key]),
    deviceCount: devs.filter((d) => d.device.device.typeKey === t.key).length,
  }));
}

/** Sends a device the speed that applies now, if it is online with reply firmware. */
export async function pushInterval(deps: AutomationDeps, actor: { id: string; name: string }, d: DeviceWithState, reason: string): Promise<boolean> {
  if (d.device.commandMode !== 'json' || !isOnline(d, deps.clock()) || deps.publisher.cannot?.(d.device.slug, 'interval')) return false;
  try {
    const seconds = currentInterval(devicePlan(d.device), deps.clock());
    const cmd = await systemDispatch(deps, actor, d.device.id, 'interval', reason, { seconds });
    if (cmd.status === 'failed') return false;
    await deps.stores.devices.setSentInterval(d.device.id, seconds);
    return true;
  } catch {
    return false;
  }
}

/** Admin changes one type's speeds: every device of that type without its own speeds follows (scope 1.9). */
export async function saveTypeInterval(deps: AutomationDeps, user: User, typeKey: string, plan: IntervalPlan | null, c: Confirmation | undefined): Promise<{ updated: number; sentTo: number }> {
  const p = toPrincipal(user);
  if (!can(p, 'manageSettings')) throw new ForbiddenError('Only an Admin can change reporting speeds.');
  const type = getType(typeKey);
  if (!type) throw new NotFoundError('Unknown device type.');
  if (plan) {
    const e = intervalPlanProblems(plan);
    if (e.length) throw new InputError(e);
  }
  const reason = await confirmChange(deps, user, c, 'Reporting speed changed');
  const settings = await deps.stores.settings.get();
  const typeIntervals = { ...(settings.typeIntervals ?? {}) };
  if (plan) typeIntervals[typeKey] = { liveSec: plan.liveSec, idleSec: plan.idleSec, ...(plan.liveFrom && plan.liveTo ? { liveFrom: plan.liveFrom, liveTo: plan.liveTo } : {}) };
  else delete typeIntervals[typeKey];
  await deps.stores.settings.put({ ...settings, typeIntervals, updatedAt: deps.clock().toISOString(), updatedByName: user.name });
  const eff = typePlan(typeIntervals, typeKey);
  const devs = (await allDevices(deps)).filter((d) => d.device.device.typeKey === typeKey && !d.device.device.intervalCustom);
  let sentTo = 0;
  await mapLimit(devs, 8, async ({ device: d }) => {
    const { idleIntervalSec: _i, liveFrom: _f, liveTo: _t, ...rest } = d.device;
    const next: Device = { ...rest, expectedIntervalSec: eff.liveSec, ...(eff.idleSec !== eff.liveSec ? { idleIntervalSec: eff.idleSec } : {}), ...(eff.liveFrom ? { liveFrom: eff.liveFrom, liveTo: eff.liveTo } : {}) };
    await deps.stores.devices.update(d.device, next);
    if (await pushInterval(deps, user, { ...d, device: next }, `Reporting speed for ${type.label}`)) sentTo++;
  });
  await audit(deps, user, 'Reporting speed changed', `${type.label}: live ${secondsText(eff.liveSec)}, idle ${secondsText(eff.idleSec)}${eff.liveFrom ? `, live ${eff.liveFrom}–${eff.liveTo}` : ''}; ${devs.length} devices`, reason);
  return { updated: devs.length, sentTo };
}

/** Runs with the tick: when a live window opens or closes, the device is told its new speed (scope 1.9). */
export async function runIntervals(deps: AutomationDeps): Promise<number> {
  const now = deps.clock();
  let sent = 0;
  const due = (await allDevices(deps)).filter(({ device: d }) => d.device.liveFrom && d.device.commandMode === 'json'
    && d.state.sentIntervalSec !== currentInterval(devicePlan(d.device), now)
    && !(d.state.liveViewUntil && Date.parse(d.state.liveViewUntil) > now.getTime()) && isOnline(d, now));
  await mapLimit(due, 8, async ({ device: d }) => {
    if (await pushInterval(deps, { id: 'intervals', name: 'Reporting speed' }, d, 'The reporting window changed')) sent++;
  });
  return sent;
}

export const LIVE_VIEW = { seconds: 5, minutes: [2, 5, 10] as const };

/** Live view (scope 1.9, DEV-20): the device reports every 5 seconds for a few minutes. */
export async function startLiveView(deps: AutomationDeps, user: User, deviceId: string, minutes: number): Promise<{ until: string; commandId: string }> {
  const p = toPrincipal(user);
  const d = await deps.stores.devices.get(deviceId);
  if (!d || d.device.archivedAt || !can(p, 'view', d.device)) throw new NotFoundError('This device does not exist, or you do not have access to it.');
  if (!can(p, 'control', d.device)) throw new ForbiddenError('Your role can view this device but cannot ask it to report faster.');
  if (!(LIVE_VIEW.minutes as readonly number[]).includes(minutes)) throw new InputError(['Choose 2, 5 or 10 minutes.']);
  const until = new Date(deps.clock().getTime() + minutes * 60_000).toISOString();
  const cmd = await systemDispatch(deps, { id: user.id, name: user.name }, deviceId, 'interval', `Live view for ${minutes} minutes`, { seconds: LIVE_VIEW.seconds, forSec: minutes * 60 });
  await deps.stores.devices.setLiveView(deviceId, until);
  return { until, commandId: cmd.id };
}

// ================================================================ automation rules

const OPS = ['<', '<=', '>', '>=', '=', '!='] as const;
const OP_WORDS: Record<(typeof OPS)[number], string> = { '<': 'below', '<=': 'at or below', '>': 'above', '>=': 'at or above', '=': 'equal to', '!=': 'not equal to' };

export function ruleHolds(op: AutoRule['op'], value: number | string, reading: number | string | undefined): boolean {
  if (reading === undefined) return false;
  if (typeof value === 'number' && typeof reading === 'number') {
    switch (op) {
      case '<': return reading < value;
      case '<=': return reading <= value;
      case '>': return reading > value;
      case '>=': return reading >= value;
      case '=': return reading === value;
      case '!=': return reading !== value;
    }
  }
  const a = String(reading).toLowerCase();
  const b = String(value).toLowerCase();
  return op === '=' ? a === b : op === '!=' ? a !== b : false;
}

function conditionText(r: AutoRuleShape, device: Device | null): string {
  const type = device ? getType(device.typeKey) : undefined;
  const m = type ? getMetric(type, r.metric) : undefined;
  const unit = m?.unit ? ` ${m.unit}` : '';
  const hold = r.forSec ? ` for ${secondsText(r.forSec)}` : '';
  return `${m?.label ?? r.metric} ${OP_WORDS[r.op]} ${r.value}${unit}${hold}`;
}

function actionText(r: AutoRuleShape, names: Map<string, string>): string {
  const a = r.action;
  if (a.kind === 'alert') return `Alert ${a.roles.join(', ')}: ${a.message}`;
  const name = names.get(a.deviceId) ?? 'a removed device';
  return `Switch ${name} ${a.command.toUpperCase()}${a.undoAfterMin ? `, then ${a.command === 'on' ? 'OFF' : 'ON'} after ${a.undoAfterMin} min` : ''}`;
}

async function ruleDto(deps: Pick<AutomationDeps, 'stores'>, r: AutoRule, names: Map<string, string>): Promise<AutoRuleDto> {
  const d = await deps.stores.devices.getMeta(r.deviceId);
  return {
    id: r.id, name: r.name, enabled: r.enabled, deviceId: r.deviceId, deviceName: names.get(r.deviceId) ?? 'A removed device',
    metric: r.metric, op: r.op, value: r.value, forSec: r.forSec, action: r.action, cooldownSec: r.cooldownSec,
    conditionText: conditionText(r, d), actionText: actionText(r, names),
    ...(r.lastRunAt ? { lastRunAt: r.lastRunAt } : {}), updatedAt: r.updatedAt, updatedByName: r.updatedByName,
  };
}

/** A rule is visible to someone who sees its watched device (and its target device, for a command). */
function seesRule(p: Principal, r: AutoRule, devs: Map<string, Device>): boolean {
  if (p.role === 'Admin' && p.siteIds === '*') return true;
  const watched = devs.get(r.deviceId);
  if (!watched || !deviceAllowed(p, watched)) return false;
  if (r.action.kind === 'command') {
    const target = devs.get(r.action.deviceId);
    return Boolean(target && deviceAllowed(p, target));
  }
  return true;
}

export async function listAutoRules(deps: Pick<AutomationDeps, 'stores'>, user: User): Promise<{ rules: AutoRuleDto[]; mayEdit: boolean }> {
  const p = toPrincipal(user);
  if (!can(p, 'viewAutomation')) throw new ForbiddenError('Your role cannot see automation rules.');
  const { devices } = await visibleDevicesWithSites(deps.stores, p);
  const devs = new Map(devices.map((d) => [d.device.device.id, d.device.device]));
  const names = new Map(devices.map((d) => [d.device.device.id, d.device.device.name]));
  const rules = (await deps.stores.rules.list()).filter((r) => seesRule(p, r, devs)).sort((a, b) => a.name.localeCompare(b.name));
  return { rules: await Promise.all(rules.map((r) => ruleDto(deps, r, names))), mayEdit: can(p, 'editAutomation') };
}

async function ruleProblems(deps: Pick<AutomationDeps, 'stores'>, p: Principal, r: AutoRuleShape): Promise<string[]> {
  const e: string[] = [];
  const name = r.name?.trim() ?? '';
  if (name.length < 2 || name.length > 80 || !SAFE_TEXT.test(name)) e.push('Give the rule a name of 2 to 80 characters, without < or >.');
  const watched = await deps.stores.devices.getMeta(r.deviceId);
  if (!watched || watched.archivedAt || !deviceAllowed(p, watched)) return [...e, 'Choose a device you look after to watch.'];
  const type = getType(watched.typeKey)!;
  const metric = getMetric(type, r.metric);
  if (!metric) e.push(`Choose a reading of ${type.label}.`);
  if (!OPS.includes(r.op)) e.push('Choose a comparison.');
  if (metric && metric.kind !== 'text' && (typeof r.value !== 'number' || !Number.isFinite(r.value))) e.push('The value must be a number.');
  if (metric && metric.kind === 'text' && (typeof r.value !== 'string' || !r.value.trim() || r.value.length > 40 || !SAFE_TEXT.test(r.value) || !['=', '!='].includes(r.op))) {
    e.push('For a text reading, compare with "equal to" or "not equal to" and a short word.');
  }
  if (!Number.isInteger(r.forSec) || r.forSec < 0 || r.forSec > 86_400) e.push('"How long" must be 0 to 86,400 seconds.');
  if (!Number.isInteger(r.cooldownSec) || r.cooldownSec < 60 || r.cooldownSec > 86_400) e.push('The waiting time between two runs must be 1 minute to 24 hours.');
  const a = r.action;
  if (!a || typeof a !== 'object') return [...e, 'Choose what the rule does.'];
  if (a.kind === 'command') {
    const target = await deps.stores.devices.getMeta(a.deviceId);
    if (!target || target.archivedAt || !deviceAllowed(p, target)) e.push('Choose a device you look after to switch.');
    else if (!getType(target.typeKey)?.controllable) e.push(`${target.name} reports readings only; a rule cannot switch it.`);
    if (a.command !== 'on' && a.command !== 'off') e.push('Choose ON or OFF.');
    if (a.undoAfterMin !== undefined && (!Number.isInteger(a.undoAfterMin) || a.undoAfterMin < 1 || a.undoAfterMin > 1440)) e.push('"Switch back after" must be 1 to 1,440 minutes.');
  } else if (a.kind === 'alert') {
    if (!Array.isArray(a.roles) || !a.roles.length || a.roles.some((x) => !ROLES.includes(x))) e.push('Choose who gets the alert.');
    const msg = a.message?.trim() ?? '';
    if (msg.length < 3 || msg.length > 200 || !SAFE_TEXT.test(msg)) e.push('Write the alert text: 3 to 200 characters, without < or >.');
  } else e.push('Choose what the rule does.');
  return e;
}

export async function saveAutoRule(deps: AutomationDeps, user: User, id: string | undefined, input: AutoRuleShape & { confirm?: Confirmation }): Promise<AutoRuleDto> {
  const p = toPrincipal(user);
  if (!can(p, 'editAutomation')) throw new ForbiddenError('Your role can view automation rules but not change them.');
  const prev = id ? await deps.stores.rules.get(id) : null;
  if (id && !prev) throw new NotFoundError('This rule does not exist.');
  if (prev) {
    const devs = new Map((await allDevices(deps)).map((d) => [d.device.device.id, d.device.device]));
    if (!seesRule(p, prev, devs)) throw new NotFoundError('This rule does not exist.');
  }
  const errors = await ruleProblems(deps, p, input);
  if (errors.length) throw new InputError(errors);
  const reason = await confirmChange(deps, user, input.confirm, id ? 'Automation rule changed' : 'Automation rule added');
  const now = deps.clock().toISOString();
  const a = input.action;
  const r: AutoRule = {
    id: prev?.id ?? `rule_${rid()}`, name: input.name.trim(), enabled: input.enabled, deviceId: input.deviceId, metric: input.metric, op: input.op,
    value: typeof input.value === 'string' ? input.value.trim() : input.value, forSec: input.forSec, cooldownSec: input.cooldownSec,
    action: a.kind === 'command'
      ? { kind: 'command', deviceId: a.deviceId, command: a.command, ...(a.undoAfterMin ? { undoAfterMin: a.undoAfterMin } : {}) }
      : { kind: 'alert', roles: [...new Set(a.roles)], message: a.message.trim() },
    ...(p.role === 'Vendor' ? { vendor: p.vendor } : prev?.vendor ? { vendor: prev.vendor } : {}),
    createdAt: prev?.createdAt ?? now, updatedAt: now, updatedById: user.id, updatedByName: user.name,
    ...(prev?.lastRunAt ? { lastRunAt: prev.lastRunAt } : {}),
  };
  await deps.stores.rules.put(r);
  // The changed rule starts fresh, so an alert of the old one ends here.
  if (prev?.activeAlertId) await endRuleAlert(deps, prev.activeAlertId, now);
  const names = new Map((await allDevices(deps)).map((d) => [d.device.device.id, d.device.device.name]));
  const dto = await ruleDto(deps, r, names);
  await audit(deps, user, id ? 'Automation rule changed' : 'Automation rule added', `${r.name}: when ${dto.conditionText}, ${dto.actionText}${r.enabled ? '' : ' (switched off)'}`, reason);
  return dto;
}

export async function deleteAutoRule(deps: AutomationDeps, user: User, id: string, c: Confirmation | undefined): Promise<void> {
  const p = toPrincipal(user);
  if (!can(p, 'editAutomation')) throw new ForbiddenError('Your role can view automation rules but not change them.');
  const r = await deps.stores.rules.get(id);
  const devs = new Map((await allDevices(deps)).map((d) => [d.device.device.id, d.device.device]));
  if (!r || !seesRule(p, r, devs)) throw new NotFoundError('This rule does not exist.');
  const reason = await confirmChange(deps, user, c, 'Automation rule deleted');
  await deps.stores.rules.delete(id);
  if (r.activeAlertId) await endRuleAlert(deps, r.activeAlertId, deps.clock().toISOString());
  await audit(deps, user, 'Automation rule deleted', r.name, reason);
}

export async function autoRuleRuns(deps: Pick<AutomationDeps, 'stores'>, user: User, id: string): Promise<RuleRunDto[]> {
  const p = toPrincipal(user);
  if (!can(p, 'viewAutomation')) throw new ForbiddenError('Your role cannot see automation rules.');
  const r = await deps.stores.rules.get(id);
  const devs = new Map((await allDevices(deps)).map((d) => [d.device.device.id, d.device.device]));
  if (!r || !seesRule(p, r, devs)) throw new NotFoundError('This rule does not exist.');
  return (await deps.stores.rules.runs(id, 100)).map((x) => ({ at: x.at, value: x.value, result: x.result, detail: x.detail }));
}

/** Called for every new reading: checks the rules watching that device (scope 1.10). */
export async function evaluateRules(deps: AutomationDeps & AlertDeps, device: Device, values: Record<string, number | string>, receivedAt: string): Promise<void> {
  const rules = (await deps.stores.rules.forDevice(device.id)).filter((r) => r.enabled);
  for (const r of rules) {
    if (!(r.metric in values)) continue;
    const reading = values[r.metric]!;
    const holds = ruleHolds(r.op, r.value, reading);
    if (!holds) {
      if (r.holdingSince) await deps.stores.rules.setHolding(r.id, null);
      if (r.activeAlertId) {
        await endRuleAlert(deps, r.activeAlertId, receivedAt);
        await deps.stores.rules.setAlert(r.id, null);
      }
      continue;
    }
    const since = r.holdingSince ?? receivedAt;
    if (!r.holdingSince) await deps.stores.rules.setHolding(r.id, receivedAt);
    if (Date.parse(receivedAt) - Date.parse(since) < r.forSec * 1000) continue;
    const notBefore = new Date(Date.parse(receivedAt) - r.cooldownSec * 1000).toISOString();
    // Once per spell: the rule runs again only after the condition stopped and came back.
    if (!(await deps.stores.rules.claimRun(r.id, receivedAt, notBefore, since))) continue;
    const run = await runAction(deps, r, device, reading, receivedAt);
    await deps.stores.rules.addRun({ ruleId: r.id, at: receivedAt, value: reading, ...run });
    await auditRun(deps, r, device, `Reading ${reading}. ${run.detail}`, run.result);
  }
}

/** Every run of a rule is in the audit log too (scope AUD-02), also when it did nothing and why. */
const auditRun = (deps: Pick<AutomationDeps, 'stores' | 'clock'>, r: AutoRule, d: { id: string; name: string } | undefined, detail: string, result: 'ok' | 'skipped' | 'failed') =>
  audit(deps, { id: `rule:${r.id}`, name: `Rule: ${r.name}` }, 'Automation rule run', detail, undefined, d, result === 'failed' ? 'failed' : 'ok');

async function runAction(deps: AutomationDeps & AlertDeps, r: AutoRule, device: Device, reading: number | string, at: string): Promise<{ result: 'ok' | 'skipped' | 'failed'; detail: string }> {
  const a = r.action;
  if (a.kind === 'alert') {
    const alertId = await raiseRuleAlert(deps, device, r.id, `${r.name}: ${a.message}`, a.roles, at);
    if (!alertId) return { result: 'skipped', detail: 'An alert from this rule is still open.' };
    await deps.stores.rules.setAlert(r.id, alertId);
    return { result: 'ok', detail: `Alert raised for ${a.roles.join(', ')}.` };
  }
  const target = await deps.stores.devices.get(a.deviceId);
  if (!target || target.device.archivedAt) return { result: 'failed', detail: 'The device to switch no longer exists.' };
  if (!isAuto(target)) return { result: 'skipped', detail: `${target.device.name} is in Manual mode, so the rule leaves it alone.` };
  try {
    const cmd = await systemDispatch(deps, { id: `rule:${r.id}`, name: `Rule: ${r.name}` }, a.deviceId, a.command, `Rule "${r.name}": reading ${reading}`);
    if (a.undoAfterMin) {
      await deps.stores.rules.addFollowUp({ ruleId: r.id, at: new Date(Date.parse(at) + a.undoAfterMin * 60_000).toISOString(), deviceId: a.deviceId, command: a.command === 'on' ? 'off' : 'on' });
    }
    return { result: cmd.status === 'failed' ? 'failed' : 'ok', detail: `${target.device.name} ${a.command.toUpperCase()}: ${statusWords(cmd)}` };
  } catch (err) {
    return { result: 'failed', detail: `${target.device.name} ${a.command.toUpperCase()} not sent: ${(err as Error).message}` };
  }
}

/** Runs with the tick: "close the valve after N minutes" commands that are now due. */
export async function runRuleFollowUps(deps: AutomationDeps): Promise<number> {
  const now = deps.clock().toISOString();
  let n = 0;
  for (const f of await deps.stores.rules.dueFollowUps(now)) {
    if (!(await deps.stores.rules.takeFollowUp(f))) continue;
    const r = await deps.stores.rules.get(f.ruleId);
    const target = await deps.stores.devices.get(f.deviceId);
    let run: { result: 'ok' | 'skipped' | 'failed'; detail: string };
    if (!r || !target) run = { result: 'failed', detail: 'The rule or device no longer exists.' };
    else if (!isAuto(target)) run = { result: 'skipped', detail: `${target.device.name} is in Manual mode, so it was not switched back.` };
    else {
      try {
        const cmd = await systemDispatch(deps, { id: `rule:${r.id}`, name: `Rule: ${r.name}` }, f.deviceId, f.command, `Rule "${r.name}": switch back after the set time`);
        run = { result: 'ok', detail: `${target.device.name} ${f.command.toUpperCase()} (switched back): ${statusWords(cmd)}` };
      } catch (err) {
        run = { result: 'failed', detail: `${target.device.name} ${f.command.toUpperCase()} (switch back) not sent: ${(err as Error).message}` };
      }
    }
    await deps.stores.rules.addRun({ ruleId: f.ruleId, at: now, value: '', ...run });
    if (r) await auditRun(deps, r, target?.device, run.detail, run.result);
    n++;
  }
  return n;
}

/** Everything timed that is not a command timeout. Locally every 15 s; in AWS from the scheduled window. */
export async function runAutomationTick(deps: AutomationDeps): Promise<void> {
  await runSchedules(deps);
  await runScheduledReboots(deps);
  await runRuleFollowUps(deps);
  await runIntervals(deps);
  await runDailySchedulePush(deps);
}

/** What the schedule, reboot and rule forms choose from: only devices this person looks after. */
export async function automationOptions(deps: Pick<AutomationDeps, 'stores'>, user: User) {
  const { sites, devices } = await visibleDevicesWithSites(deps.stores, toPrincipal(user));
  const keys = new Set(devices.map((d) => d.device.device.typeKey));
  return {
    sites: sites.map((s) => ({ id: s.id, name: s.name })),
    types: Object.values(DEVICE_TYPES).filter((x) => keys.has(x.key)).sort((a, b) => a.label.localeCompare(b.label)).map((x) => ({
      key: x.key, label: x.label, controllable: x.controllable, metrics: x.metrics.map((m) => ({ key: m.key, label: m.label, unit: m.unit, text: m.kind === 'text' })),
    })),
    devices: devices.map(({ device: { device: d } }) => ({
      id: d.id, name: d.name, typeKey: d.typeKey, siteId: d.siteId, controllable: Boolean(getType(d.typeKey)?.controllable), reboot: rebootReaches({}, d),
    })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}
