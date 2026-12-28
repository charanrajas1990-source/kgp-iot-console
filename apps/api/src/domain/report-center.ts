/**
 * Scope 4: the seven reports, filtered by date range, location, type and device. Everything comes
 * from stored records; nothing is estimated, and what cannot be known is said in the notes. Every
 * device is checked against the person's access before anything about it is read.
 */
import {
  addDays, can, connectivity, expectedIntervalAt, getType, istDate, istDayStart, istWeekday, OFFLINE_MULTIPLIER, REPORT_TITLES, REPORTS_NOW,
  type DeviceComparison, type DeviceSummary, type ReportCell, type ReportDto, type ReportGroup, type ReportKey, type ReportSection,
} from '@kgp/shared';
import type { DeviceWithState, Site } from '../store/devices.ts';
import type { MetricSummary, SummaryItem } from '../store/telemetry.ts';
import { problemText } from './alerts.ts';
import { auditScope } from './audit-log.ts';
import type { AuthedUser } from './auth.ts';
import { mapLimit } from './billing.ts';
import { statusWords } from './commands.ts';
import type { DomainDeps } from './devices.ts';
import { InputError, NotFoundError } from './errors.ts';
import { allowedSites } from './fleet.ts';
import { dayRise } from './metering.ts';
import { joinPresence, mergeSummaries, presenceOf, type Presence } from './rollup.ts';

export interface ReportQuery { from?: string; to?: string; site?: string; type?: string; device?: string; group?: ReportGroup }
type Row = { d: DeviceWithState; site: Site };

const DAY_MS = 86_400_000;
const MAX_DAYS = 366;
const round = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
const typeLabel = (k: string) => getType(k)?.label ?? k;

function period(q: ReportQuery, now: Date): { from: string; to: string; days: string[] } {
  const today = istDate(now);
  const to = q.to ?? today;
  const from = q.from ?? addDays(to, -6);
  if (![from, to].every((x) => /^\d{4}-\d{2}-\d{2}$/.test(x) && !Number.isNaN(Date.parse(x)))) throw new InputError(['Choose the dates.']);
  if (from > to) throw new InputError(['The start date must not be after the end date.']);
  if (from > today) throw new InputError(['The period has not started yet.']);
  if ((Date.parse(to) - Date.parse(from)) / DAY_MS >= MAX_DAYS) throw new InputError([`Choose a period of at most ${MAX_DAYS} days.`]);
  const days: string[] = [];
  for (let d = from; d <= to && d <= today; d = addDays(d, 1)) days.push(d);
  return { from, to, days };
}

/** Devices the person may see that match the filters. Archived ones stay: the past does not change. */
async function chosen(deps: DomainDeps, actor: AuthedUser, q: ReportQuery): Promise<Row[]> {
  const sites = (await allowedSites(deps.stores, actor)).filter((s) => !q.site || s.id === q.site);
  if (q.site && !sites.length) throw new NotFoundError('This location does not exist, or you do not have access to it.');
  if (q.type && !getType(q.type)) throw new InputError(['Choose a device type.']);
  const lists = await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)));
  const rows = lists.flatMap((l, i) => l.filter((d) => can(actor, 'view', d.device) && (!q.type || d.device.typeKey === q.type) && (!q.device || d.device.id === q.device)).map((d) => ({ d, site: sites[i]! })));
  if (q.device && !rows.length) throw new NotFoundError('This device does not exist, does not match the other filters, or you do not have access to it.');
  return rows.sort((a, b) => a.site.name.localeCompare(b.site.name) || a.d.device.name.localeCompare(b.d.device.name));
}

export async function buildReport(deps: DomainDeps, actor: AuthedUser, report: ReportKey, q: ReportQuery): Promise<ReportDto> {
  const now = deps.clock();
  const p = period(q, now);
  const rows = await chosen(deps, actor, q);
  const start = istDayStart(p.from);
  const end = new Date(Math.min(istDayStart(addDays(p.to, 1)).getTime(), now.getTime()));
  const ctx = { deps, actor, rows, start, end, now, days: p.days, group: q.group ?? 'day' };
  const made = await BUILDERS[report](ctx);
  const site = q.site ? rows[0]?.site.name ?? (await deps.stores.sites.get(q.site))?.name : undefined;
  return {
    report, title: REPORT_TITLES[report], from: p.from, to: p.to, generatedAt: now.toISOString(),
    filters: [
      ...(REPORTS_NOW.includes(report) ? [] : [`Period: ${p.from} to ${p.to} (India time)`]),
      `Location: ${site ?? 'all you can see'}`, `Type: ${q.type ? typeLabel(q.type) : 'all'}`,
      ...(q.device ? [`Device: ${rows[0]!.d.device.name}`] : []), ...(report === 'energy' ? [`Per ${ctx.group}`] : []),
    ],
    ...made,
  };
}

interface Ctx { deps: DomainDeps; actor: AuthedUser; rows: Row[]; start: Date; end: Date; now: Date; days: string[]; group: ReportGroup }
type Made = { sections: ReportSection[]; notes: string[] };

// ---------------------------------------------------------------- summary

/** The client's own "Summary" and "Device Details" tables. Only what is measured: no savings or efficiency. */
async function summary(c: Ctx): Promise<Made> {
  const live = c.rows.filter((r) => !r.d.device.archivedAt);
  const ids = new Set(live.map((r) => r.d.device.id));
  const sites = [...new Set(live.map((r) => r.site.id))];
  const started = (await Promise.all(sites.map((s) => c.deps.stores.alerts.forSite(s, c.start.toISOString(), 20_000)))).flat().filter((a) => ids.has(a.deviceId) && a.openedAt < c.end.toISOString());
  const open = new Set((await c.deps.stores.alerts.active()).map((a) => a.deviceId).filter((id) => ids.has(id)));
  const state = (r: Row) => connectivity(r.d.state.lastSeenAt, expectedIntervalAt(r.d.device, c.now), c.now);
  const words = { online: 'Online', offline: 'Offline', never: 'Waiting for first data' } as const;
  const n = (k: keyof typeof words) => live.filter((r) => state(r) === k).length;
  const share = (x: number) => (live.length ? `${x} (${round((100 * x) / live.length, 1).toFixed(1)}%)` : '0');
  const per = (await energy({ ...c, rows: live })).sections[1]!.rows;
  const sum = (i: number) => { const v = per.flatMap((r) => (typeof r[i] === 'number' ? [r[i] as number] : [])); return v.length ? `${round(v.reduce((a, b) => a + b, 0), 2)} kWh` : 'No readings'; };
  const lines: ReportCell[][] = [
    ['Total devices', String(live.length)], ['Online', share(n('online'))], ['Offline', share(n('offline'))], ['Waiting for first data', share(n('never'))],
    ['With an active alert', String(live.filter((r) => open.has(r.d.device.id)).length)], ['Energy used in the period', sum(3)], ['Solar energy generated in the period', sum(4)], ['Alerts started in the period', String(started.length)],
  ];
  return {
    sections: [
      { title: 'Summary', columns: [{ label: 'Metric', kind: 'text' }, { label: 'Value', kind: 'text' }], rows: lines },
      {
        title: 'Device details',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Status', kind: 'text' }, { label: 'Main reading', kind: 'text' }, { label: 'Health', kind: 'text' }],
        rows: live.map((r) => {
          const type = getType(r.d.device.typeKey);
          const m = type?.metrics.find((x) => x.key === type.primary);
          const v = m ? r.d.state.values[m.key] : undefined;
          const s = state(r);
          return [r.d.device.name, typeLabel(r.d.device.typeKey), r.site.name, words[s], v === undefined || !m ? null : `${m.label}: ${typeof v === 'number' ? round(v, m.decimals ?? 0) : v}${m.unit ? ` ${m.unit}` : ''}`,
            open.has(r.d.device.id) ? 'Active alert' : s === 'online' ? 'Normal' : words[s]];
        }),
      },
    ],
    notes: ['Status, reading and health are as they are now. Energy and alerts are for the chosen period. Energy is the rise of each device\'s own counter; nothing is estimated.'],
  };
}

// ---------------------------------------------------------------- energy

const monthName = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayName = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function bucketOf(day: string, group: ReportGroup): { key: string; label: string } {
  if (group === 'month') return { key: day.slice(0, 7), label: monthName.format(new Date(`${day}T00:00:00Z`)) };
  if (group === 'week') { const mon = addDays(day, -istWeekday(day)); return { key: mon, label: `Week of ${dayName.format(new Date(`${mon}T00:00:00Z`))}` }; }
  return { key: day, label: dayName.format(new Date(`${day}T00:00:00Z`)) };
}

const ENERGY_TYPES = ['street_light', 'smart_meter', 'ev_charger', 'solar'] as const;

async function energy({ deps, rows, days, group }: Ctx): Promise<Made> {
  const list = rows.filter((r) => getType(r.d.device.typeKey)?.energy);
  const buckets = new Map<string, { label: string; byType: Map<string, number> }>();
  for (const day of days) { const b = bucketOf(day, group); if (!buckets.has(b.key)) buckets.set(b.key, { label: b.label, byType: new Map() }); }
  const missing: string[] = [];
  const per = await mapLimit(list, 8, async ({ d, site }) => {
    const e = getType(d.device.typeKey)!.energy!;
    const items = await deps.stores.summaries.range('D', d.device.id, addDays(days[0]!, -1), days.at(-1)!);
    const by = new Map(items.map((i) => [i.bucket, i.metrics[e.metric] as MetricSummary | undefined]));
    let sum = 0;
    let seen = 0;
    let before = by.get(addDays(days[0]!, -1));
    for (const day of days) {
      const s = by.get(day);
      const v = dayRise(before, s);
      if (s) before = s;
      if (v === null) continue;
      seen++;
      sum += v;
      const b = buckets.get(bucketOf(day, group).key)!.byType;
      b.set(d.device.typeKey, (b.get(d.device.typeKey) ?? 0) + v);
    }
    if (seen < days.length) missing.push(d.device.name);
    return { d, site, role: e.role, sum, seen };
  });
  const cols = ENERGY_TYPES.map((k) => typeLabel(k));
  const line = (get: (k: string) => number | undefined): ReportCell[] => ENERGY_TYPES.map((k) => { const v = get(k); return v === undefined ? null : round(v, 2); });
  const totals = new Map<string, number>();
  for (const x of per) totals.set(x.d.device.typeKey, (totals.get(x.d.device.typeKey) ?? 0) + x.sum);
  const num = (label: string) => ({ label, kind: 'number' as const, decimals: 2 });
  return {
    sections: [
      {
        title: `Energy per ${group}, kWh`,
        columns: [{ label: 'Period', kind: 'text' }, ...cols.map((c, i) => num(`${c}, ${ENERGY_TYPES[i] === 'solar' ? 'generated' : 'used'}`))],
        rows: [...buckets.values()].map((b) => [b.label, ...line((k) => b.byType.get(k))]),
        total: ['Total', ...line((k) => totals.get(k))],
      },
      {
        title: 'Per device, whole period',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, num('Used, kWh'), num('Generated, kWh'), { label: 'Days with readings', kind: 'number' }],
        rows: per.map((x) => [x.d.device.name, typeLabel(x.d.device.typeKey), x.site.name, x.seen && x.role !== 'generation' ? round(x.sum, 2) : null, x.seen && x.role === 'generation' ? round(x.sum, 2) : null, x.seen]),
      },
    ],
    notes: [
      'Each figure is the rise of the device\'s own energy counter. Nothing is estimated.',
      ...(missing.length ? [`No readings on some days for: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}.`] : []),
    ],
  };
}

// ---------------------------------------------------------------- uptime

/** Offline time inside [start, end], from what the device sent. */
export function offlinePeriods(p: Presence | undefined, start: number, end: number, silentSec: number): { from: number; to: number; ongoing: boolean }[] {
  if (end <= start) return [];
  if (!p) return [{ from: start, to: end, ongoing: true }];
  const out: { from: number; to: number; ongoing: boolean }[] = [];
  const add = (from: number, to: number, ongoing = false) => {
    const a = Math.max(from, start); const b = Math.min(to, end);
    if (b > a) out.push({ from: a, to: b, ongoing });
  };
  // A silence counts as offline from the moment the console calls the device offline.
  const lateBy = silentSec * 1000;
  if (Date.parse(p.firstAt) - start > lateBy) add(start, Date.parse(p.firstAt));
  for (const [a, b] of p.gaps) add(Date.parse(a) + lateBy, Date.parse(b));
  if (end - Date.parse(p.lastAt) > lateBy) add(Date.parse(p.lastAt) + lateBy, end, true);
  return out;
}

async function uptime({ deps, rows, start, end, now, days }: Ctx): Promise<Made> {
  const periods: ReportCell[][] = [];
  const list = await mapLimit(rows, 8, async ({ d, site }): Promise<ReportCell[]> => {
    const dev = d.device;
    const silent = OFFLINE_MULTIPLIER * expectedIntervalAt(dev, now);
    const items = await deps.stores.summaries.range('D', dev.id, addDays(days[0]!, -1), days.at(-1)!);
    const presence = joinPresence(items.map((i) => presenceOf(i)).filter((x): x is Presence => !!x), silent);
    const from = Math.max(start.getTime(), Date.parse(dev.createdAt));
    const to = Math.min(end.getTime(), dev.archivedAt ? Date.parse(dev.archivedAt) : Infinity);
    const base = [dev.name, typeLabel(dev.typeKey), site.name];
    if (!d.state.lastSeenAt || to <= from) return [...base, null, 0, null, null, null, to <= from ? 'Not in use in this period' : 'No data yet'];
    const off = offlinePeriods(presence, from, to, silent);
    for (const o of off) periods.push([dev.name, site.name, new Date(o.from).toISOString(), o.ongoing ? null : new Date(o.to).toISOString(), (o.to - o.from) / 1000]);
    const down = off.reduce((n, o) => n + o.to - o.from, 0);
    return [...base, round(100 * (1 - down / (to - from)), 2), off.length, down / 1000, off.length ? Math.max(...off.map((o) => o.to - o.from)) / 1000 : 0, d.state.lastSeenAt, off.at(-1)?.ongoing ? 'Offline at the end' : 'Online at the end'];
  });
  return {
    sections: [
      {
        title: 'Uptime per device',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Online, %', kind: 'number', decimals: 2 }, { label: 'Times offline', kind: 'number' }, { label: 'Offline in all', kind: 'seconds' }, { label: 'Longest', kind: 'seconds' }, { label: 'Last seen', kind: 'time' }, { label: 'State', kind: 'text' }],
        rows: list,
      },
      {
        title: 'Offline periods',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'From', kind: 'time' }, { label: 'To', kind: 'time' }, { label: 'Length', kind: 'seconds' }],
        rows: periods.sort((a, b) => String(b[2]).localeCompare(String(a[2]))),
      },
    ],
    notes: ['A device is offline when nothing arrived for three times its reporting interval. The period starts at that moment. An empty "To" means it was still offline.', 'Time before a device was added is not counted.'],
  };
}

/** The comparison table of all devices (scope DSH-07, DSH-09), from the same records as the reports. */
export async function deviceComparison(deps: DomainDeps, actor: AuthedUser, days: number): Promise<DeviceComparison> {
  const now = deps.clock();
  const list = period({ from: addDays(istDate(now), 1 - days) }, now).days;
  const start = istDayStart(list[0]!).getTime();
  const rows = (await chosen(deps, actor, {})).filter((r) => !r.d.device.archivedAt);
  const sites = [...new Map(rows.map((r) => [r.site.id, r.site])).values()];
  const count = new Map<string, number>();
  for (const a of (await Promise.all(sites.map((s) => deps.stores.alerts.forSite(s.id, new Date(start).toISOString(), 20_000)))).flat()) count.set(a.deviceId, (count.get(a.deviceId) ?? 0) + 1);
  const devices = await mapLimit(rows, 8, async ({ d, site }): Promise<DeviceSummary> => {
    const dev = d.device;
    const type = getType(dev.typeKey);
    const m = type?.metrics.find((x) => x.key === type.primary);
    const items = await deps.stores.summaries.range('D', dev.id, addDays(list[0]!, -1), list.at(-1)!);
    const s = m ? mergeSummaries(items.filter((i) => i.bucket >= list[0]!)).metrics[m.key] : undefined;
    const silent = OFFLINE_MULTIPLIER * expectedIntervalAt(dev, now);
    const from = Math.max(start, Date.parse(dev.createdAt));
    const presence = joinPresence(items.map((i) => presenceOf(i)).filter((x): x is Presence => !!x), silent);
    const down = offlinePeriods(presence, from, now.getTime(), silent).reduce((n, o) => n + o.to - o.from, 0);
    const dec = Math.max(m?.decimals ?? 0, 1);
    return {
      id: dev.id, name: dev.name, typeKey: dev.typeKey, siteName: site.name, metric: m?.key ?? '', label: m?.label ?? '', unit: m?.unit ?? '', decimals: dec,
      avg: s ? round(s.sum / s.count, dec) : null, min: s ? round(s.min, dec) : null, max: s ? round(s.max, dec) : null,
      uptime: d.state.lastSeenAt && now.getTime() > from ? round(100 * (1 - down / (now.getTime() - from)), 1) : null, alerts: count.get(dev.id) ?? 0,
    };
  });
  const up = devices.flatMap((x) => (x.uptime === null ? [] : [x.uptime]));
  return { days, devices, averageUptime: up.length ? round(up.reduce((a, b) => a + b, 0) / up.length, 1) : null };
}

// ---------------------------------------------------------------- readings

async function readings({ deps, rows, days }: Ctx): Promise<Made> {
  type Agg = { n: number; sum: number; min: number; max: number };
  const byType = new Map<string, Agg>();
  const per = await mapLimit(rows, 8, async ({ d, site }) => {
    const items: SummaryItem[] = await deps.stores.summaries.range('D', d.device.id, days[0]!, days.at(-1)!);
    const m = mergeSummaries(items).metrics;
    return (getType(d.device.typeKey)?.metrics ?? []).flatMap((x): ReportCell[][] => {
      const s = x.kind === 'number' ? m[x.key] : undefined;
      if (!s || x.kind !== 'number') return [];
      const k = `${d.device.typeKey}|${x.key}`;
      const a = byType.get(k) ?? { n: 0, sum: 0, min: Infinity, max: -Infinity };
      byType.set(k, { n: a.n + s.count, sum: a.sum + s.sum, min: Math.min(a.min, s.min), max: Math.max(a.max, s.max) });
      const dec = Math.max(x.decimals, 1);
      return [[d.device.name, site.name, x.label, x.unit, round(s.min, dec), round(s.sum / s.count, dec), round(s.max, dec), s.count]];
    });
  });
  const mma = [{ label: 'Minimum', kind: 'number' as const, decimals: 1 }, { label: 'Average', kind: 'number' as const, decimals: 1 }, { label: 'Maximum', kind: 'number' as const, decimals: 1 }, { label: 'Readings', kind: 'number' as const }];
  const types = [...new Set(rows.map((r) => r.d.device.typeKey))].sort((a, b) => typeLabel(a).localeCompare(typeLabel(b)));
  return {
    sections: [
      {
        title: 'Per device type',
        columns: [{ label: 'Type', kind: 'text' }, { label: 'Parameter', kind: 'text' }, { label: 'Unit', kind: 'text' }, ...mma],
        rows: types.flatMap((t) => (getType(t)?.metrics ?? []).flatMap((x): ReportCell[][] => {
          const a = byType.get(`${t}|${x.key}`);
          if (!a || x.kind !== 'number') return [];
          const dec = Math.max(x.decimals, 1);
          return [[typeLabel(t), x.label, x.unit, round(a.min, dec), round(a.sum / a.n, dec), round(a.max, dec), a.n]];
        })),
      },
      { title: 'Per device', columns: [{ label: 'Device', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Parameter', kind: 'text' }, { label: 'Unit', kind: 'text' }, ...mma], rows: per.flat() },
    ],
    notes: ['The average is over every reading received in the period.'],
  };
}

// ---------------------------------------------------------------- alerts

async function alerts({ deps, rows, start, end, now }: Ctx): Promise<Made> {
  const by = new Map(rows.map((r) => [r.d.device.id, r]));
  const sites = [...new Map(rows.map((r) => [r.site.id, r.site])).values()];
  const list = (await Promise.all(sites.map((s) => deps.stores.alerts.forSite(s.id, start.toISOString(), 20_000)))).flat()
    .filter((a) => a.openedAt < end.toISOString() && by.has(a.deviceId)).sort((a, b) => b.openedAt.localeCompare(a.openedAt));
  const active = list.filter((a) => !a.resolvedAt).length;
  return {
    sections: [
      {
        title: 'Alerts',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Problem', kind: 'text' }, { label: 'Started', kind: 'time' }, { label: 'Ended', kind: 'time' }, { label: 'Lasted', kind: 'seconds' }, { label: 'Acknowledged by', kind: 'text' }, { label: 'Acknowledged', kind: 'time' }, { label: 'Note', kind: 'text' }, { label: 'Outcome', kind: 'text' }],
        rows: list.map((a) => [a.deviceName, typeLabel(a.typeKey), by.get(a.deviceId)!.site.name, problemText(a), a.openedAt, a.resolvedAt ?? null,
          (Date.parse(a.resolvedAt ?? now.toISOString()) - Date.parse(a.openedAt)) / 1000, a.ackByName ?? null, a.ackAt ?? null, a.ackNote ?? null,
          a.resolvedAt ? (a.ackAt ? 'Resolved, acknowledged' : 'Resolved, not acknowledged') : a.ackAt ? 'Active, acknowledged' : 'Active']),
      },
    ],
    notes: [`${list.length} alerts started in this period; ${active} are still active. For an active alert, "Lasted" is the time until now.`],
  };
}

// ---------------------------------------------------------------- commands

async function commands({ deps, actor, rows, start, end }: Ctx): Promise<Made> {
  const by = new Map(rows.map((r) => [r.d.device.id, r]));
  const from = start.toISOString(); const to = end.toISOString();
  const cmds = (await mapLimit(rows, 8, (r) => deps.stores.commands.rangeForDevice(r.d.device.id, from, to))).flat();
  const out: ReportCell[][] = cmds.map((c) => [c.createdAt, c.deviceName, by.get(c.deviceId)!.site.name, c.actionLabel, c.userName, c.reason, statusWords(c), c.repliedAt ? (Date.parse(c.repliedAt) - Date.parse(c.createdAt)) / 1000 : null]);
  // Changes of schedules and rules are records of the audit log; who may read those is decided there.
  const mine = await auditScope(deps, actor);
  const months = [...new Set([from, to].map((x) => istDate(new Date(x)).slice(0, 7)))];
  for (let m = months[0]!; m < (months.at(-1) ?? m);) { m = addDays(`${m}-28`, 5).slice(0, 7); if (!months.includes(m)) months.push(m); }
  const narrowed = rows.length === 1;
  const changes = (await Promise.all(months.map((m) => deps.stores.audit.month(m, 20_000)))).flatMap((x) => x.entries)
    .filter((e) => /^(Schedule|Reboot scheduled|Scheduled reboot|Reporting speed|Automation rule)/.test(e.action) && e.at >= from && e.at < to && mine(e) && (e.deviceId ? by.has(e.deviceId) : !narrowed));
  out.push(...changes.map((e): ReportCell[] => [e.at, e.deviceName ?? null, e.deviceId ? by.get(e.deviceId)!.site.name : null, `${e.action}: ${e.detail ?? ''}`, e.userName ?? null, e.reason ?? null, e.result === 'ok' ? 'Saved' : e.result === 'denied' ? 'Refused' : 'Failed', null]));
  out.sort((a, b) => String(b[0]).localeCompare(String(a[0])));
  return {
    sections: [{
      title: 'Commands and changes',
      columns: [{ label: 'Time', kind: 'time' }, { label: 'Device', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Action', kind: 'text' }, { label: 'User', kind: 'text' }, { label: 'Reason', kind: 'text' }, { label: 'Result', kind: 'text' }, { label: 'Answered in', kind: 'seconds' }],
      rows: out,
    }],
    notes: ['A name starting with "Schedule:" or "Rule:" means the console sent the command by itself.'],
  };
}

// ---------------------------------------------------------------- firmware and inventory

async function firmware({ rows, deps, start, end }: Ctx): Promise<Made> {
  const versions = new Map<string, number>();
  for (const { d } of rows) { const k = `${typeLabel(d.device.typeKey)}|${d.state.info?.firmware ?? 'Not reported'}`; versions.set(k, (versions.get(k) ?? 0) + 1); }
  // Only the chosen devices this person reaches, in the chosen days.
  const mine = new Set(rows.map((r) => r.d.device.id));
  const words: Record<string, string> = { updated: 'Updated', failed: 'Failed', cancelled: 'Stopped', held: 'Waiting for the test batch' };
  const history: ReportCell[][] = [];
  for (const j of (await deps.stores.updates.jobs(500)).filter((x) => x.createdAt >= start.toISOString() && x.createdAt < end.toISOString())) {
    for (const u of await deps.stores.updates.devices(j.id)) if (mine.has(u.deviceId)) history.push([u.startedAt ?? j.createdAt, u.deviceName, u.fromVersion ?? null, j.version, words[u.stage] ?? 'Running', u.detail ?? null, j.createdByName, j.reason]);
  }
  return {
    sections: [
      {
        title: 'Version of every device',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Version', kind: 'text' }, { label: 'Last seen', kind: 'time' }],
        rows: rows.filter((r) => !r.d.device.archivedAt).map(({ d, site }) => [d.device.name, typeLabel(d.device.typeKey), site.name, d.state.info?.firmware ?? null, d.state.lastSeenAt ?? null]),
      },
      {
        title: 'Devices per version', columns: [{ label: 'Type', kind: 'text' }, { label: 'Version', kind: 'text' }, { label: 'Devices', kind: 'number' }],
        rows: [...versions].sort((a, b) => a[0].localeCompare(b[0])).map(([k, n]) => [...k.split('|'), n]),
      },
      {
        title: 'Update history',
        columns: [{ label: 'Started', kind: 'time' }, { label: 'Device', kind: 'text' }, { label: 'From', kind: 'text' }, { label: 'To', kind: 'text' }, { label: 'Result', kind: 'text' }, { label: 'Detail', kind: 'text' }, { label: 'Asked by', kind: 'text' }, { label: 'Reason', kind: 'text' }],
        rows: history,
      },
    ],
    notes: ['The version is what the device itself reported last. An empty version means it has not reported one.'],
  };
}

async function inventory({ rows, now }: Ctx): Promise<Made> {
  const live = rows.filter((r) => !r.d.device.archivedAt);
  const count = (key: (r: Row) => string) => {
    const m = new Map<string, { wifi: number; lte: number }>();
    for (const r of live) { const k = key(r); const c = m.get(k) ?? { wifi: 0, lte: 0 }; if (r.d.device.network === 'WiFi') c.wifi++; else c.lte++; m.set(k, c); }
    return [...m].sort((a, b) => a[0].localeCompare(b[0])).map(([k, c]): ReportCell[] => [k, c.wifi, c.lte, c.wifi + c.lte]);
  };
  const cols = (label: string) => [{ label, kind: 'text' as const }, { label: 'WiFi', kind: 'number' as const }, { label: 'LTE', kind: 'number' as const }, { label: 'Devices', kind: 'number' as const }];
  const all = count(() => 'Total')[0];
  const table = (title: string, label: string, key: (r: Row) => string): ReportSection => ({ title, columns: cols(label), rows: count(key), ...(all ? { total: all } : {}) });
  const words = { online: 'Online', offline: 'Offline', never: 'Waiting for first data' } as const;
  return {
    sections: [
      {
        title: 'All devices',
        columns: [{ label: 'Device', kind: 'text' }, { label: 'Device ID', kind: 'text' }, { label: 'Type', kind: 'text' }, { label: 'Location', kind: 'text' }, { label: 'Vendor', kind: 'text' }, { label: 'Connectivity', kind: 'text' }, { label: 'Status', kind: 'text' }, { label: 'Added', kind: 'time' }],
        rows: live.map(({ d, site }) => [d.device.name, d.device.slug, typeLabel(d.device.typeKey), site.name, d.device.vendor ?? null, d.device.network, words[connectivity(d.state.lastSeenAt, expectedIntervalAt(d.device, now), now)], d.device.createdAt]),
      },
      table('By type', 'Type', (r) => typeLabel(r.d.device.typeKey)), table('By location', 'Location', (r) => r.site.name), table('By vendor', 'Vendor', (r) => r.d.device.vendor ?? 'No vendor'),
    ],
    notes: ['Shows the devices in use now. Removed devices are left out.'],
  };
}

const BUILDERS: Record<ReportKey, (c: Ctx) => Promise<Made>> = { summary, energy, uptime, readings, alerts, commands, firmware, inventory };
