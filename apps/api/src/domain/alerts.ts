import { randomBytes } from 'node:crypto';
import {
  can, connectivity, deviceAllowed, DEVICE_TYPES, expectedIntervalAt, formatDateTime, formatNumber, getMetric, getType, limitBreach,
  type AlertDetailDto, type AlertDto, type AlertRuleShape, type Role, type AlertsPage, type DeviceRuleDto, type DeviceTypeDef, type EmailStatus, type Principal, type TypeRuleDto,
} from '@kgp/shared';
import type { Config } from '../config.ts';
import type { LivePush } from '../live/push.ts';
import type { Channel } from '../notify/notifier.ts';
import type { Alert, Settings, StoredRule } from '../store/alerts.ts';
import type { Device } from '../store/devices.ts';
import type { PushChannel } from '../notify/push.ts';
import type { Command } from '../store/commands.ts';
import { ALERT_ROLES, orgOf } from './settings.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { toPrincipal } from './auth.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { allowedSites, visibleDeviceIds } from './fleet.ts';

export interface AlertDeps {
  stores: Stores;
  clock: () => Date;
  live: LivePush;
  email: Channel;
  config: Pick<Config, 'webOrigin'>;
  log?: (msg: string) => void;
  push?: PushChannel;
}

const rid = () => randomBytes(9).toString('base64url');
export const RULE_DEFAULTS = { delaySec: 0, cooldownMin: 15 };

/** The reference HTML's limit for a type, as a rule. */
export function referenceRule(type: DeviceTypeDef): AlertRuleShape {
  return {
    ...(type.limit ? { limit: { ...type.limit } } : {}),
    enabled: Boolean(type.limit), delaySec: RULE_DEFAULTS.delaySec, cooldownMin: RULE_DEFAULTS.cooldownMin, email: true,
    offline: { enabled: true, email: true },
  };
}

const shape = (r: AlertRuleShape): AlertRuleShape => ({
  ...(r.limit ? { limit: { metric: r.limit.metric, ...(r.limit.low !== undefined ? { low: r.limit.low } : {}), ...(r.limit.high !== undefined ? { high: r.limit.high } : {}) } } : {}),
  enabled: r.enabled, delaySec: r.delaySec, cooldownMin: r.cooldownMin, email: r.email, offline: { enabled: r.offline.enabled, email: r.offline.email },
});

/** All stored rules, cached briefly; any change clears the cache. */
class RuleCache {
  private rules: StoredRule[] | undefined;
  private until = 0;
  async get(stores: Stores, now: number): Promise<StoredRule[]> {
    if (!this.rules || now > this.until) {
      this.rules = await stores.alerts.rules();
      this.until = now + 15_000;
    }
    return this.rules;
  }
  clear() { this.rules = undefined; }
}
export const ruleCache = new RuleCache();

/** Device rule, else type rule, else the reference default. */
export function effectiveRule(rules: StoredRule[], device: Pick<Device, 'id' | 'typeKey'>): AlertRuleShape | undefined {
  const type = getType(device.typeKey);
  if (!type) return undefined;
  const dev = rules.find((r) => r.deviceId === device.id && r.typeKey === device.typeKey);
  if (dev) return shape(dev);
  const t = rules.find((r) => !r.deviceId && r.typeKey === device.typeKey);
  return t ? shape(t) : referenceRule(type);
}

export async function rulesNow(deps: Pick<AlertDeps, 'stores' | 'clock'>) {
  return ruleCache.get(deps.stores, deps.clock().getTime());
}

// ---------- the life of an alert ----------

function toDto(a: Alert, siteName: string): AlertDto {
  const type = getType(a.typeKey);
  return {
    id: a.id, kind: a.kind, deviceId: a.deviceId, deviceName: a.deviceName, siteId: a.siteId, siteName, typeKey: a.typeKey,
    ...(a.metric ? { metric: a.metric } : {}), ...(a.direction ? { direction: a.direction } : {}),
    ...(a.limit !== undefined ? { limit: a.limit } : {}), ...(a.value !== undefined ? { value: a.value } : {}),
    ...(a.lastValue !== undefined ? { lastValue: a.lastValue } : {}), ...(a.message ? { message: a.message } : {}),
    openedAt: a.openedAt, ...(a.resolvedAt ? { resolvedAt: a.resolvedAt } : {}),
    ...(a.ackAt ? { ackAt: a.ackAt, ackByName: a.ackByName ?? '', ackNote: a.ackNote ?? '' } : {}),
    email: a.email, lifeSafety: Boolean(type?.lifeSafety),
  };
}

async function siteNames(stores: Stores): Promise<Map<string, string>> {
  return new Map((await stores.sites.list()).map((s) => [s.id, s.name]));
}

/** Plain sentence for an alert, used in emails and the audit log. */
export const problemOf = (a: AlertDto) => problemText(a as Parameters<typeof problemText>[0]);
export function problemText(a: Pick<Alert, 'kind' | 'typeKey' | 'metric' | 'direction' | 'limit' | 'value' | 'message'>): string {
  if (a.kind === 'offline') return 'Stopped reporting (offline)';
  if (a.kind === 'rule') return a.message ?? 'Automation rule';
  if (a.kind === 'command') return a.message ?? 'A command failed';
  if (a.kind === 'update') return a.message ?? 'A firmware update failed';
  const type = getType(a.typeKey);
  const m = type && a.metric ? getMetric(type, a.metric) : undefined;
  const unit = m?.unit ? ` ${m.unit}` : '';
  const fmt = (v: number | undefined) => (v === undefined ? '?' : formatNumber(v, m?.decimals ?? 1));
  return `${m?.label ?? a.metric} is ${a.direction === 'low' ? 'low' : 'high'}: ${fmt(a.value)}${unit} (limit ${a.direction === 'low' ? 'at least' : 'at most'} ${fmt(a.limit)}${unit})`;
}

/** Who hears about an alert: the chosen roles, each only for devices they reach (scope ALT-07). */
async function audience(deps: AlertDeps, alert: Alert, settings: Settings, roles?: Role[]) {
  const chosen = roles ?? settings.alertRoles ?? ALERT_ROLES;
  const [users, dev] = await Promise.all([deps.stores.users.list(), deps.stores.devices.getMeta(alert.deviceId)]);
  const scope = dev ?? { id: alert.deviceId, siteId: alert.siteId };
  return users.filter((u) => !u.disabledAt && chosen.includes(u.role) && deviceAllowed(toPrincipal(u), scope));
}

async function notify(deps: AlertDeps, alert: Alert, siteName: string, wantEmail: boolean, roles?: Role[]): Promise<EmailStatus> {
  const settings = await deps.stores.settings.get();
  const people = await audience(deps, alert, settings, roles);
  // The phone first: it is quick, and it does not depend on the email settings.
  await deps.push?.send(people.map((u) => u.id), { title: alert.deviceName, body: `${problemText(alert)} · ${siteName}`, url: `/alerts/${alert.id}`, tag: alert.id })
    .catch((err: Error) => deps.log?.(`push failed: ${err.message}`));
  if (!wantEmail || !settings.alertEmails) return 'off';
  if (!deps.email.configured) return 'not_configured';
  const to = people.filter((u) => u.alertEmails ?? true).map((u) => u.email);
  if (to.length === 0) return 'no_recipients';
  const type = getType(alert.typeKey);
  const lines = [
    `${orgOf(settings).name} console: alert`,
    '',
    `Device: ${alert.deviceName} (${type?.label ?? alert.typeKey})`,
    `Site: ${siteName}`,
    `Problem: ${problemText(alert)}`,
    `Since: ${formatDateTime(alert.openedAt)} IST`,
    '',
    `Open the device: ${deps.config.webOrigin}/devices/${alert.deviceId}`,
    'Acknowledge it in the console under Alerts.',
    ...(type?.lifeSafety ? ['', 'Important: this console is an extra view. It does not replace a certified fire, smoke or gas alarm system.'] : []),
    '',
    'You receive this because you look after this device. An Admin can turn these emails off for you.',
  ];
  const subject = alert.kind === 'offline' ? `Alert: ${alert.deviceName} stopped reporting` : `Alert: ${alert.deviceName}: ${problemText(alert)}`;
  const r = await deps.email.send({ to, subject, text: lines.join('\n') });
  if (!r.ok) deps.log?.(`alert email failed: ${r.error}`);
  return r.ok ? 'sent' : 'failed';
}

async function openAlert(deps: AlertDeps, alert: Alert, wantEmail: boolean, roles?: Role[]): Promise<boolean> {
  if (!(await deps.stores.alerts.open(alert))) return false;
  const names = await siteNames(deps.stores);
  const siteName = names.get(alert.siteId) ?? alert.siteId;
  deps.live.alert?.(toDto(alert, siteName));
  // Email after the alert is saved, so a slow mail service never delays the alert itself.
  const email = await notify(deps, alert, siteName, wantEmail, roles).catch((): EmailStatus => 'failed');
  await deps.stores.alerts.setEmail(alert.id, email);
  deps.live.alert?.(toDto({ ...alert, email }, siteName));
  return true;
}

/** An alert raised by an automation rule, emailed to the chosen roles for that device. Returns its id, or null if one is open. */
export async function raiseRuleAlert(deps: AlertDeps, device: Device, ruleId: string, message: string, roles: Role[], at: string): Promise<string | null> {
  const alert: Alert = {
    id: `al_${rid()}`, kind: 'rule', stateKey: `rule#${ruleId}`, deviceId: device.id, deviceName: device.name, siteId: device.siteId,
    typeKey: device.typeKey, message, openedAt: at, email: 'off',
  };
  return (await openAlert(deps, alert, true, roles)) ? alert.id : null;
}

/** Ends a rule's alert when its condition no longer holds. */
export async function endRuleAlert(deps: AlertDeps, alertId: string, at: string): Promise<void> {
  await closeAlert(deps, alertId, at);
}

async function closeAlert(deps: AlertDeps, alertId: string, at: string): Promise<void> {
  const a = await deps.stores.alerts.get(alertId);
  if (!a) return;
  const done = await deps.stores.alerts.resolve(a, at);
  if (done) deps.live.alert?.(toDto(done, (await siteNames(deps.stores)).get(done.siteId) ?? done.siteId));
}

/** Called by ingest for every reading that became the device's latest. Uses server receive time. */
export async function evaluateReading(deps: AlertDeps, device: Device, values: Record<string, number | string>, receivedAt: string): Promise<void> {
  const { alerts } = deps.stores;
  // A message ends an offline alert.
  const off = await alerts.state(device.id, 'offline');
  if (off.activeAlertId) await closeAlert(deps, off.activeAlertId, receivedAt);

  const rule = effectiveRule(await rulesNow(deps), device);
  const st = await alerts.state(device.id, 'limit');
  const value = rule?.limit ? values[rule.limit.metric] : undefined;
  if (!rule || !rule.enabled || !rule.limit) {
    if (st.activeAlertId) await closeAlert(deps, st.activeAlertId, receivedAt);
    else if (st.breachSince) await alerts.setBreachSince(device.id, 'limit', null);
    return;
  }
  if (typeof value !== 'number') return; // this message did not carry the watched reading
  const dir = limitBreach(rule.limit, value);
  if (!dir) {
    if (st.activeAlertId) await closeAlert(deps, st.activeAlertId, receivedAt);
    else if (st.breachSince) await alerts.setBreachSince(device.id, 'limit', null);
    return;
  }
  if (st.activeAlertId) {
    await alerts.setLastValue(st.activeAlertId, value);
    return;
  }
  const at = Date.parse(receivedAt);
  // One reading past the limit may be a stray value: the alert waits for the next one (scope ALT-02).
  if (!st.breachSince) { await alerts.setBreachSince(device.id, 'limit', receivedAt); return; }
  if (at - Date.parse(st.breachSince) < rule.delaySec * 1000) return;
  if (st.lastResolvedAt && at - Date.parse(st.lastResolvedAt) < rule.cooldownMin * 60_000) return;
  await openAlert(deps, {
    id: `al_${rid()}`, kind: 'limit', deviceId: device.id, deviceName: device.name, siteId: device.siteId, typeKey: device.typeKey,
    metric: rule.limit.metric, direction: dir, limit: dir === 'low' ? rule.limit.low! : rule.limit.high!, value, lastValue: value,
    openedAt: receivedAt, email: 'off',
  }, rule.email);
}

/**
 * A command that failed or got no answer raises an alert (scope ALT-04); the next one that works ends it.
 * The person who pressed the button sees the result at once; this tells everyone else who should know.
 */
export async function commandOutcome(deps: AlertDeps, c: Command, ok: boolean): Promise<void> {
  await failureAlert(deps, 'command', c.deviceId, ok, `Command "${c.actionLabel}" ${c.status === 'no_reply' ? 'got no answer' : `failed${c.detail ? `: ${c.detail}` : ''}`}`);
}

/** The same for a firmware update of one device. */
export async function updateOutcome(deps: AlertDeps, d: { deviceId: string; detail?: string }, version: string, ok: boolean): Promise<void> {
  await failureAlert(deps, 'update', d.deviceId, ok, `Update to ${version} failed${d.detail ? `: ${d.detail}` : ''}`);
}

async function failureAlert(deps: AlertDeps, kind: 'command' | 'update', deviceId: string, ok: boolean, message: string): Promise<void> {
  const st = await deps.stores.alerts.state(deviceId, kind);
  const at = deps.clock().toISOString();
  if (ok) { if (st.activeAlertId) await closeAlert(deps, st.activeAlertId, at); return; }
  if (st.activeAlertId) return;
  const d = await deps.stores.devices.getMeta(deviceId);
  if (!d || d.archivedAt) return;
  await openAlert(deps, { id: `al_${rid()}`, kind, deviceId: d.id, deviceName: d.name, siteId: d.siteId, typeKey: d.typeKey, openedAt: at, email: 'off', message: message.slice(0, 300) }, true);
}

/** Opens and closes offline alerts. Runs every 30 seconds locally (EventBridge each minute in AWS). */
export async function sweepOffline(deps: AlertDeps): Promise<number> {
  const now = deps.clock();
  const rules = await rulesNow(deps);
  const sites = await deps.stores.sites.list();
  let opened = 0;
  for (const s of sites) {
    for (const d of await deps.stores.devices.listBySite(s.id)) {
      if (d.device.archivedAt || !d.state.lastSeenAt) continue; // never reported is not an outage
      const conn = connectivity(d.state.lastSeenAt, expectedIntervalAt(d.device, now), now);
      const st = await deps.stores.alerts.state(d.device.id, 'offline');
      const rule = effectiveRule(rules, d.device);
      if (conn === 'online' || !rule?.offline.enabled) {
        if (st.activeAlertId) await closeAlert(deps, st.activeAlertId, now.toISOString());
        continue;
      }
      if (st.activeAlertId) continue;
      if (st.lastResolvedAt && now.getTime() - Date.parse(st.lastResolvedAt) < rule.cooldownMin * 60_000) continue;
      await openAlert(deps, {
        id: `al_${rid()}`, kind: 'offline', deviceId: d.device.id, deviceName: d.device.name, siteId: d.device.siteId, typeKey: d.device.typeKey,
        openedAt: now.toISOString(), email: 'off',
      }, rule.offline.email);
      opened++;
    }
  }
  return opened;
}

// ---------- reading and acknowledging ----------

export interface AlertQuery {
  status: 'active' | 'unacknowledged' | 'all';
  siteId?: string;
  deviceId?: string;
  page: number;
  pageSize: number;
  days: number;
}

/** Everything the person may see: active alerts of any age plus the last `days` days. */
async function visibleAlerts(deps: Pick<AlertDeps, 'stores' | 'clock'>, p: Principal, days: number): Promise<{ alerts: Alert[]; names: Map<string, string> }> {
  const [sites, ids] = await Promise.all([allowedSites(deps.stores, p), visibleDeviceIds(deps.stores, p)]);
  const allowed = new Set(sites.map((s) => s.id));
  const since = new Date(deps.clock().getTime() - days * 86400_000).toISOString();
  const [recent, active] = await Promise.all([
    Promise.all(sites.map((s) => deps.stores.alerts.forSite(s.id, since))).then((x) => x.flat()),
    deps.stores.alerts.active(),
  ]);
  const byId = new Map<string, Alert>();
  for (const a of [...recent, ...active]) if (allowed.has(a.siteId) && (ids === '*' || ids.has(a.deviceId))) byId.set(a.id, a);
  const alerts = [...byId.values()].sort((a, b) => (a.openedAt < b.openedAt ? 1 : -1));
  return { alerts, names: new Map(sites.map((s) => [s.id, s.name])) };
}

export async function listAlerts(deps: Pick<AlertDeps, 'stores' | 'clock'>, p: Principal, q: AlertQuery): Promise<AlertsPage> {
  const { alerts, names } = await visibleAlerts(deps, p, q.days);
  const counts = { active: alerts.filter((a) => !a.resolvedAt).length, unacknowledged: alerts.filter((a) => !a.ackAt).length };
  const filtered = alerts
    .filter((a) => (q.status === 'active' ? !a.resolvedAt : q.status === 'unacknowledged' ? !a.ackAt : true))
    .filter((a) => (q.siteId ? a.siteId === q.siteId : true))
    .filter((a) => (q.deviceId ? a.deviceId === q.deviceId : true));
  const start = (q.page - 1) * q.pageSize;
  return {
    alerts: filtered.slice(start, start + q.pageSize).map((a) => toDto(a, names.get(a.siteId) ?? a.siteId)),
    total: filtered.length, page: q.page, pageSize: q.pageSize, counts,
  };
}

/** One alert with what came before it on the same device (Appendix A, "Alert detail"). */
export async function alertDetail(deps: Pick<AlertDeps, 'stores' | 'clock'>, p: Principal, id: string): Promise<AlertDetailDto> {
  const a = await deps.stores.alerts.get(id);
  const dev = a ? (await deps.stores.devices.getMeta(a.deviceId)) ?? { id: a.deviceId, siteId: a.siteId } : null;
  if (!a || !dev || !can(p, 'view', dev)) throw new NotFoundError('This alert does not exist, or you do not have access to its device.');
  const names = await siteNames(deps.stores);
  const { alerts } = await visibleAlerts(deps, p, 90);
  return {
    alert: toDto(a, names.get(a.siteId) ?? a.siteId),
    earlier: alerts.filter((x) => x.deviceId === a.deviceId && x.id !== a.id && x.openedAt <= a.openedAt).slice(0, 10).map((x) => toDto(x, names.get(x.siteId) ?? x.siteId)),
  };
}

export async function acknowledge(deps: AlertDeps, user: User, id: string, note: string): Promise<AlertDto> {
  const p = toPrincipal(user);
  const a = await deps.stores.alerts.get(id);
  const dev = a ? (await deps.stores.devices.getMeta(a.deviceId)) ?? { id: a.deviceId, siteId: a.siteId } : null;
  if (!a || !dev || !can(p, 'view', dev)) throw new NotFoundError('This alert does not exist, or you do not have access to its device.');
  if (!can(p, 'acknowledgeAlerts', dev)) throw new ForbiddenError('Your role can see alerts but cannot acknowledge them.');
  const clean = note.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  if (clean.length < 3) throw new InputError(['Write a short note about what was done or checked (at least 3 characters).']);
  if (clean.length > 500) throw new InputError(['Keep the note to 500 characters or fewer.']);
  const now = deps.clock().toISOString();
  const done = await deps.stores.alerts.acknowledge(id, { id: user.id, name: user.name }, clean, now);
  if (!done) {
    const cur = await deps.stores.alerts.get(id);
    throw new ConflictError(`Already acknowledged by ${cur?.ackByName ?? 'someone else'}.`);
  }
  await deps.stores.audit.append({
    id: rid(), at: now, userId: user.id, userName: user.name, deviceId: a.deviceId, deviceName: a.deviceName,
    action: 'Alert acknowledged', reason: clean, result: 'ok', detail: problemText(a),
  });
  const dto = toDto(done, (await siteNames(deps.stores)).get(done.siteId) ?? done.siteId);
  deps.live.alert?.(dto);
  return dto;
}

// ---------- rules (Admin) ----------

export function ruleProblems(typeKey: string, r: AlertRuleShape): string[] {
  const type = getType(typeKey);
  if (!type) return ['Unknown device type.'];
  const errors: string[] = [];
  if (r.limit) {
    const m = getMetric(type, r.limit.metric);
    if (!m || m.kind !== 'number') errors.push('Choose a reading that is a number.');
    const { low, high } = r.limit;
    if (low === undefined && high === undefined) errors.push('Enter a lowest value, a highest value, or both.');
    if ([low, high].some((v) => v !== undefined && !Number.isFinite(v))) errors.push('Limits must be numbers.');
    if (low !== undefined && high !== undefined && low >= high) errors.push('The lowest value must be below the highest value.');
  } else if (r.enabled) {
    errors.push('Choose a reading and its limits, or turn reading alerts off.');
  }
  if (!Number.isInteger(r.delaySec) || r.delaySec < 0 || r.delaySec > 3600) errors.push('The delay must be a whole number of seconds from 0 to 3600.');
  if (!Number.isInteger(r.cooldownMin) || r.cooldownMin < 0 || r.cooldownMin > 1440) errors.push('The quiet time must be a whole number of minutes from 0 to 1440.');
  return errors;
}

export async function listRules(deps: Pick<AlertDeps, 'stores' | 'clock'>): Promise<{ types: TypeRuleDto[]; devices: DeviceRuleDto[] }> {
  const rules = await deps.stores.alerts.rules();
  const types: TypeRuleDto[] = Object.values(DEVICE_TYPES).sort((a, b) => a.label.localeCompare(b.label)).map((type) => {
    const stored = rules.find((r) => !r.deviceId && r.typeKey === type.key);
    return stored
      ? { typeKey: type.key, ...shape(stored), changed: true, updatedAt: stored.updatedAt, updatedByName: stored.updatedByName }
      : { typeKey: type.key, ...referenceRule(type), changed: false };
  });
  const names = await siteNames(deps.stores);
  const devices: DeviceRuleDto[] = [];
  for (const r of rules.filter((x) => x.deviceId)) {
    const d = await deps.stores.devices.getMeta(r.deviceId!);
    if (!d || d.archivedAt) continue;
    devices.push({ deviceId: d.id, deviceName: d.name, typeKey: d.typeKey, siteName: names.get(d.siteId) ?? d.siteId, ...shape(r), updatedAt: r.updatedAt, updatedByName: r.updatedByName });
  }
  return { types, devices: devices.sort((a, b) => a.deviceName.localeCompare(b.deviceName)) };
}

export async function saveRule(deps: Pick<AlertDeps, 'stores' | 'clock'>, user: User, target: { typeKey?: string; deviceId?: string }, input: AlertRuleShape): Promise<void> {
  let typeKey = target.typeKey;
  let deviceName: string | undefined;
  if (target.deviceId) {
    const d = await deps.stores.devices.getMeta(target.deviceId);
    if (!d || d.archivedAt) throw new NotFoundError('Device not found.');
    typeKey = d.typeKey;
    deviceName = d.name;
  }
  if (!typeKey || !getType(typeKey)) throw new NotFoundError('Unknown device type.');
  const r = shape(input);
  const errors = ruleProblems(typeKey, r);
  if (errors.length) throw new InputError(errors);
  const now = deps.clock().toISOString();
  await deps.stores.alerts.putRule({ ...r, typeKey, ...(target.deviceId ? { deviceId: target.deviceId } : {}), updatedAt: now, updatedById: user.id, updatedByName: user.name });
  ruleCache.clear();
  const lim = r.limit ? `${r.limit.metric} ${r.limit.low ?? '–'} to ${r.limit.high ?? '–'}` : 'no limit';
  await deps.stores.audit.append({
    id: rid(), at: now, userId: user.id, userName: user.name, ...(target.deviceId ? { deviceId: target.deviceId, deviceName: deviceName! } : {}),
    action: 'Alert rule changed', result: 'ok',
    detail: `${target.deviceId ? 'Device' : getType(typeKey)!.label}: ${r.enabled ? lim : 'reading alerts off'}, delay ${r.delaySec} s, quiet ${r.cooldownMin} min, email ${r.email ? 'on' : 'off'}, offline ${r.offline.enabled ? 'on' : 'off'}`,
  });
}

export async function resetRule(deps: Pick<AlertDeps, 'stores' | 'clock'>, user: User, target: { typeKey?: string; deviceId?: string }): Promise<void> {
  let typeKey = target.typeKey;
  let deviceName: string | undefined;
  if (target.deviceId) {
    const d = await deps.stores.devices.getMeta(target.deviceId);
    if (!d) throw new NotFoundError('Device not found.');
    typeKey = d.typeKey;
    deviceName = d.name;
  }
  if (!typeKey || !getType(typeKey)) throw new NotFoundError('Unknown device type.');
  await deps.stores.alerts.deleteRule(typeKey, target.deviceId);
  ruleCache.clear();
  await deps.stores.audit.append({
    id: rid(), at: deps.clock().toISOString(), userId: user.id, userName: user.name,
    ...(target.deviceId ? { deviceId: target.deviceId, deviceName: deviceName! } : {}),
    action: 'Alert rule changed', result: 'ok', detail: target.deviceId ? 'Device rule removed; type rule applies' : `${getType(typeKey)!.label}: back to reference default`,
  });
}
