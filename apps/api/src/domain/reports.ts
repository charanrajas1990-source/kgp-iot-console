/**
 * Phase 5: monthly report, CSV exports and analytics. Read-only; every device is checked against
 * the user's sites. All figures come from stored readings; nothing is estimated.
 */
import {
  can, dayBefore, formatRupees, getType, istDayKey, istMonthStart, monthDayKeys, nextMonthKey,
  type BillingLine, type DailySeries, type FleetMix, type MixCounts, type InvoiceDto, type MonthlyReport, type MonthlyReportRow,
} from '@kgp/shared';
import type { Device } from '../store/devices.ts';
import type { MetricSummary } from '../store/telemetry.ts';
import { csvCell } from './audit-log.ts';
import type { AuthedUser } from './auth.ts';
import { lastCountedDay, mapLimit } from './billing.ts';
import type { DomainDeps } from './devices.ts';
import { InputError, NotFoundError } from './errors.ts';
import { allowedSites, loadVisibleDevices } from './fleet.ts';
import { dayRise, measure } from './metering.ts';
import { mergeSummaries } from './rollup.ts';

const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const csv = (head: string[], rows: unknown[][]) => `﻿${[head.map(csvCell).join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\r\n')}\r\n`;
const round1 = (n: number) => Math.round(n * 10) / 10;
const kwh = (wh: number | null | undefined) => (wh === null || wh === undefined ? '' : (wh / 1000).toFixed(3));

async function visibleDevices(deps: DomainDeps, actor: AuthedUser, siteId?: string) {
  const sites = (await allowedSites(deps.stores, actor)).filter((s) => !siteId || s.id === siteId);
  if (siteId && sites.length === 0) throw new NotFoundError('This site does not exist or you cannot see it.');
  const lists = await Promise.all(sites.map((s) => deps.stores.devices.listBySite(s.id)));
  // Archived devices stay in reports for the months they were active; access is checked per device.
  return lists.flatMap((l, i) => l.filter((d) => can(actor, 'view', d.device)).map((d) => ({ device: d.device, site: sites[i]! })));
}

// ---------------------------------------------------------------- monthly report

export async function monthlyReport(deps: DomainDeps, actor: AuthedUser, month: string, siteId?: string): Promise<MonthlyReport> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new InputError(['Choose a month.']);
  const now = deps.clock();
  const through = lastCountedDay(month, now);
  if (!through) throw new InputError(['That month has not started yet.']);
  const start = istMonthStart(month);
  const end = istMonthStart(nextMonthKey(month));
  const windowEnd = new Date(Math.min(end.getTime(), now.getTime()));
  const all = (await visibleDevices(deps, actor, siteId)).filter(({ device: d }) =>
    d.createdAt < end.toISOString() && (!d.archivedAt || d.archivedAt >= start.toISOString()));
  const siteIds = [...new Set(all.map((x) => x.site.id))];
  const alerts = (await Promise.all(siteIds.map((s) => deps.stores.alerts.forSite(s, start.toISOString(), 20_000))))
    .flat().filter((a) => a.openedAt < end.toISOString());
  const alertCount = new Map<string, number>();
  alerts.forEach((a) => alertCount.set(a.deviceId, (alertCount.get(a.deviceId) ?? 0) + 1));

  const rows = await mapLimit(all, 8, async ({ device: d, site }): Promise<MonthlyReportRow> => {
    const type = getType(d.typeKey);
    const prevDay = dayBefore(`${month}-01`);
    const items = await deps.stores.summaries.range('D', d.id, prevDay, through);
    const inMonth = items.filter((i) => i.bucket >= `${month}-01`);
    const merged = mergeSummaries(inMonth);
    const from = Math.max(start.getTime(), Date.parse(d.createdAt));
    const to = d.archivedAt ? Math.min(windowEnd.getTime(), Date.parse(d.archivedAt)) : windowEnd.getTime();
    const expected = Math.max(0, Math.floor((to - from) / 1000 / d.expectedIntervalSec));
    const primary = type?.metrics.find((m) => m.key === type.primary && m.kind === 'number');
    const p = primary ? merged.metrics[primary.key] : undefined;
    let energy: MonthlyReportRow['energy'];
    if (type?.energy) {
      const by = new Map(items.map((i) => [i.bucket, i.metrics[type.energy!.metric] as MetricSummary | undefined]));
      const m = measure(type.energy.role, by.get(prevDay), monthDayKeys(month).filter((x) => x <= through).map((day) => ({ day, s: by.get(day) })));
      energy = { role: type.energy.role, usageWh: m.usageWh, flags: m.flags.map((f) => f.code) };
    }
    return {
      deviceId: d.id, deviceName: d.name, typeKey: d.typeKey, siteId: site.id, siteName: site.name, network: d.network,
      messages: merged.messageCount, expected, completenessPct: expected ? Math.min(100, round1((merged.messageCount / expected) * 100)) : 0,
      alerts: alertCount.get(d.id) ?? 0,
      ...(p && primary ? { metric: { key: primary.key, min: p.min, avg: p.sum / p.count, max: p.max } } : {}),
      ...(energy ? { energy } : {}),
    };
  });
  rows.sort((a, b) => a.siteName.localeCompare(b.siteName) || a.deviceName.localeCompare(b.deviceName));
  return { month, ...(siteId ? { siteId } : {}), rows };
}

export function monthlyReportCsv(r: MonthlyReport): string {
  return csv(
    ['Month', 'Site', 'Device', 'Type', 'Network', 'Messages received', 'Messages expected', 'Completeness %', 'Alerts', 'Main reading', 'Min', 'Average', 'Max', 'Unit', 'Energy role', 'Energy kWh', 'Energy problems'],
    r.rows.map((x) => {
      const type = getType(x.typeKey);
      const m = x.metric ? type?.metrics.find((k) => k.key === x.metric!.key) : undefined;
      const d = m && m.kind === 'number' ? m.decimals : 2;
      return [
        r.month, x.siteName, x.deviceName, type?.label ?? x.typeKey, x.network, x.messages, x.expected, x.completenessPct.toFixed(1), x.alerts,
        m?.label ?? '', x.metric?.min.toFixed(d) ?? '', x.metric?.avg.toFixed(d) ?? '', x.metric?.max.toFixed(d) ?? '', m && m.kind === 'number' ? m.unit : '',
        x.energy?.role ?? '', kwh(x.energy?.usageWh), x.energy?.flags.join(' ') ?? '',
      ];
    }),
  );
}

/** An invoice as CSV, for accounts. */
export function invoiceCsv(inv: InvoiceDto): string {
  const status = (l: BillingLine) => (l.included ? (l.decision ? `Billed after review: ${l.decision.note}` : 'Billed') : l.decision ? `Left out: ${l.decision.note}` : 'Waiting for review');
  return csv(
    ['Invoice', 'Status', 'Site', 'Month', 'Device', 'Opening kWh', 'Closing kWh', 'Usage kWh', 'Energy ₹', 'Fixed ₹', 'GST ₹', 'Total ₹', 'Line status', 'Problems'],
    [
      ...inv.lines.map((l) => [
        inv.number ?? 'Draft', inv.status, inv.siteName, inv.month, l.deviceName, l.openingKwh ?? '', l.closingKwh ?? '', kwh(l.usageWh),
        (l.energyPaise / 100).toFixed(2), (l.fixedPaise / 100).toFixed(2), (l.gstPaise / 100).toFixed(2), (l.totalPaise / 100).toFixed(2),
        status(l), l.flags.map((f) => f.text).join(' '),
      ]),
      [inv.number ?? 'Draft', inv.status, inv.siteName, inv.month, 'Total', '', '', kwh(inv.totals.usageWh), (inv.totals.energyPaise / 100).toFixed(2),
        (inv.totals.fixedPaise / 100).toFixed(2), (inv.totals.gstPaise / 100).toFixed(2), (inv.totals.totalPaise / 100).toFixed(2), formatRupees(inv.totals.totalPaise), ''],
    ],
  );
}

// ---------------------------------------------------------------- readings CSV

export const READINGS_CSV_MAX_DAYS = 31;

export async function readingsCsv(deps: DomainDeps, actor: AuthedUser, deviceId: string, from: string, to: string): Promise<{ name: string; body: string }> {
  const d = await deps.stores.devices.getMeta(deviceId);
  if (!d || !can(actor, 'view', d)) throw new NotFoundError('This device does not exist or you cannot see it.');
  const f = Date.parse(from); const t = Date.parse(to);
  if (!Number.isFinite(f) || !Number.isFinite(t) || t <= f) throw new InputError(['Choose a start that is before the end.']);
  if (t - f > READINGS_CSV_MAX_DAYS * 86400_000) throw new InputError([`Export at most ${READINGS_CSV_MAX_DAYS} days of readings at a time.`]);
  const rows = await deps.stores.telemetry.range(d.id, new Date(f).toISOString(), new Date(t).toISOString());
  const type = getType(d.typeKey);
  const metrics = type?.metrics ?? [];
  const head = ['Time (IST)', 'Time (UTC)', ...metrics.map((m) => (m.kind === 'number' && m.unit ? `${m.label} (${m.unit})` : m.label))];
  const body = csv(head, rows.map((r) => [ist.format(new Date(r.at)), r.at, ...metrics.map((m) => r.values[m.key] ?? '')]));
  return { name: `kgp-readings-${d.slug}-${istDayKey(new Date(f))}-to-${istDayKey(new Date(t - 1))}.csv`, body };
}

// ---------------------------------------------------------------- analytics

function lastDays(now: Date, n: number): string[] {
  const today = istDayKey(now);
  return Array.from({ length: n }, (_, i) => new Date(Date.parse(`${today}T00:00:00Z`) - (n - 1 - i) * 86400_000).toISOString().slice(0, 10));
}

const checkDays = (days: number) => {
  if (![7, 30, 90].includes(days)) throw new InputError(['Choose 7, 30 or 90 days.']);
};

/** Daily energy per site (consumption, EV charging) and solar generation, in kWh. */
export async function energyTrend(deps: DomainDeps, actor: AuthedUser, days: number, siteId?: string): Promise<DailySeries> {
  checkDays(days);
  const keys = lastDays(deps.clock(), days);
  const list = (await visibleDevices(deps, actor, siteId)).filter(({ device }) => getType(device.typeKey)?.energy);
  const perDevice = await mapLimit(list, 8, async ({ device, site }) => {
    const e = getType(device.typeKey)!.energy!;
    const items = await deps.stores.summaries.range('D', device.id, dayBefore(keys[0]!), keys.at(-1)!);
    const by = new Map(items.map((i) => [i.bucket, i.metrics[e.metric] as MetricSummary | undefined]));
    return { site, role: e.role, values: keys.map((k) => dayRise(by.get(dayBefore(k)), by.get(k))) };
  });
  const series = new Map<string, { key: string; label: string; values: (number | null)[] }>();
  for (const d of perDevice) {
    const key = d.role === 'generation' ? 'solar' : d.site.id;
    const label = d.role === 'generation' ? 'Solar generation' : `${d.site.name} use`;
    const s = series.get(key) ?? { key, label, values: keys.map(() => null) };
    d.values.forEach((v, i) => { if (v !== null) s.values[i] = Math.round(((s.values[i] ?? 0) + v) * 1000) / 1000; });
    series.set(key, s);
  }
  const ordered = [...series.values()].sort((a, b) => (a.key === 'solar' ? 1 : b.key === 'solar' ? -1 : a.label.localeCompare(b.label)));
  return { days: keys, unit: 'kWh', series: ordered };
}

/** Daily average of one reading for up to 5 devices of the same type. */
export async function compareDevices(deps: DomainDeps, actor: AuthedUser, deviceIds: string[], metric: string, days: number): Promise<DailySeries> {
  checkDays(days);
  const ids = [...new Set(deviceIds)];
  if (ids.length < 1 || ids.length > 5) throw new InputError(['Choose 1 to 5 devices.']);
  const devices: Device[] = [];
  for (const id of ids) {
    const d = await deps.stores.devices.getMeta(id);
    if (!d || !can(actor, 'view', d)) throw new NotFoundError('A chosen device does not exist or you cannot see it.');
    devices.push(d);
  }
  if (new Set(devices.map((d) => d.typeKey)).size > 1) throw new InputError(['Compare devices of the same type.']);
  const m = getType(devices[0]!.typeKey)?.metrics.find((x) => x.key === metric && x.kind === 'number');
  if (!m || m.kind !== 'number') throw new InputError(['Choose a reading that these devices send.']);
  const keys = lastDays(deps.clock(), days);
  const series = await Promise.all(devices.map(async (d) => {
    const items = await deps.stores.summaries.range('D', d.id, keys[0]!, keys.at(-1)!);
    const by = new Map(items.map((i) => [i.bucket, i.metrics[metric] as MetricSummary | undefined]));
    return { key: d.id, label: d.name, values: keys.map((k) => { const s = by.get(k); return s ? Math.round((s.sum / s.count) * 10 ** m.decimals) / 10 ** m.decimals : null; }) };
  }));
  return { days: keys, unit: m.unit, series };
}

/** Connection and network counts now, overall and per allowed site (archived devices left out). */
export async function fleetMix(deps: DomainDeps, actor: AuthedUser): Promise<FleetMix> {
  const { sites, devices } = await loadVisibleDevices(deps.stores, actor, deps.clock());
  const empty = (): MixCounts => ({ online: 0, offline: 0, never: 0, WiFi: 0, LTE: 0, total: 0 });
  const all = empty();
  const per = new Map(sites.map((s) => [s.id, { ...empty(), siteId: s.id, siteName: s.name }]));
  for (const d of devices) {
    for (const c of [all, per.get(d.siteId)]) {
      if (!c) continue;
      c[d.connectivity]++; c[d.network]++; c.total++;
    }
  }
  return { all, bySite: [...per.values()] };
}
