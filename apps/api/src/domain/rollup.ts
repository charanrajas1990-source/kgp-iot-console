import { expectedIntervalAt, istDayKey, istHourKey, istHourStart, OFFLINE_MULTIPLIER } from '@kgp/shared';
import type { Stores } from '../store/index.ts';
import type { MetricSummary, SummaryItem, TelemetryRow } from '../store/telemetry.ts';

/** A change smaller than this (kWh, or the metric's unit) is noise, not a rise or a drop. */
export const STEP_EPSILON = 0.001;
/** A drop counts as "to nearly zero" when the new value is at most this, or 2 % of the value before. */
export const NEAR_ZERO = 0.1;

/** Adds one step (previous value to next) to a summary's rise and drop counts. */
function addStep(m: MetricSummary, prev: number, next: number): void {
  if (m.rise === undefined) return; // an old summary without step data stays without it
  const d = next - prev;
  if (d > STEP_EPSILON) m.rise += d;
  else if (d < -STEP_EPSILON) {
    m.drops = (m.drops ?? 0) + 1;
    if (next <= Math.max(NEAR_ZERO, prev * 0.02)) m.zeroDrops = (m.zeroDrops ?? 0) + 1;
  }
}

/** Per-metric count/sum/min/max/first/last for numeric readings, in time order. */
export function summarizeRows(rows: TelemetryRow[]): { messageCount: number; metrics: Record<string, MetricSummary> } {
  const sorted = [...rows].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const metrics: Record<string, MetricSummary> = {};
  for (const r of sorted) {
    for (const [k, v] of Object.entries(r.values)) {
      if (typeof v !== 'number' || !Number.isFinite(v)) continue;
      const m = metrics[k];
      if (!m) metrics[k] = { count: 1, sum: v, min: v, max: v, first: v, last: v, firstAt: r.at, lastAt: r.at, rise: 0, drops: 0, zeroDrops: 0 };
      else {
        addStep(m, m.last, v);
        m.count++; m.sum += v; m.min = Math.min(m.min, v); m.max = Math.max(m.max, v); m.last = v; m.lastAt = r.at;
      }
    }
  }
  return { messageCount: rows.length, metrics };
}

/** Merges summaries (in any order) into one. Steps across bucket edges are counted too. */
export function mergeSummaries(items: SummaryItem[]): { messageCount: number; metrics: Record<string, MetricSummary> } {
  const metrics: Record<string, MetricSummary> = {};
  let messageCount = 0;
  for (const it of [...items].sort((a, b) => (a.bucket < b.bucket ? -1 : 1))) {
    messageCount += it.messageCount;
    for (const [k, s] of Object.entries(it.metrics)) {
      const m = metrics[k];
      if (!m) metrics[k] = { ...s };
      else {
        // Buckets are merged in time order, so this bucket follows the merged one.
        if (s.rise === undefined || m.rise === undefined) { delete m.rise; delete m.drops; delete m.zeroDrops; }
        else {
          addStep(m, m.last, s.first);
          m.rise += s.rise; m.drops = (m.drops ?? 0) + (s.drops ?? 0); m.zeroDrops = (m.zeroDrops ?? 0) + (s.zeroDrops ?? 0);
        }
        m.count += s.count; m.sum += s.sum; m.min = Math.min(m.min, s.min); m.max = Math.max(m.max, s.max);
        if (s.firstAt < m.firstAt) { m.first = s.first; m.firstAt = s.firstAt; }
        if (s.lastAt > m.lastAt) { m.last = s.last; m.lastAt = s.lastAt; }
      }
    }
  }
  return { messageCount, metrics };
}

export type Presence = NonNullable<SummaryItem['presence']>;

/** Joins presences in time order; a silence between two of them longer than the limit is a gap too. */
export function joinPresence(list: Presence[], silentSec: number): Presence | undefined {
  const [first, ...rest] = [...list].sort((a, b) => a.firstAt.localeCompare(b.firstAt));
  if (!first) return undefined;
  const out: Presence = { ...first, gaps: [...first.gaps] };
  for (const p of rest) {
    if (Date.parse(p.firstAt) - Date.parse(out.lastAt) > silentSec * 1000) out.gaps.push([out.lastAt, p.firstAt]);
    out.gaps.push(...p.gaps);
    if (p.lastAt > out.lastAt) out.lastAt = p.lastAt;
  }
  return out;
}

/** A summary's presence; for one made before presence was kept, its first and last reading. */
export function presenceOf(i: SummaryItem): Presence | undefined {
  if (i.presence) return i.presence;
  const m = Object.values(i.metrics);
  if (!m.length) return undefined;
  return { firstAt: m.map((x) => x.firstAt).sort()[0]!, lastAt: m.map((x) => x.lastAt).sort().at(-1)!, gaps: [] };
}

function presenceOfRows(rows: TelemetryRow[], silentSec: number): Presence | undefined {
  return joinPresence(rows.map((r) => ({ firstAt: r.receivedAt, lastAt: r.receivedAt, gaps: [] })), silentSec);
}

export async function rollupHour(stores: Stores, deviceId: string, hourKey: string, now: Date, silentSec = 90): Promise<void> {
  const start = istHourStart(hourKey);
  const end = new Date(start.getTime() + 3600_000);
  const rows = await stores.telemetry.range(deviceId, start.toISOString(), end.toISOString());
  if (rows.length === 0) return;
  await stores.summaries.put('H', { deviceId, bucket: hourKey, ...summarizeRows(rows), presence: presenceOfRows(rows, silentSec)!, updatedAt: now.toISOString() });
}

export async function rollupDay(stores: Stores, deviceId: string, dayKey: string, now: Date, silentSec = 90): Promise<void> {
  const hours = await stores.summaries.range('H', deviceId, `${dayKey}T00`, `${dayKey}T23`);
  if (hours.length === 0) return;
  const presence = joinPresence(hours.map(presenceOf).filter((x): x is Presence => !!x), silentSec);
  await stores.summaries.put('D', { deviceId, bucket: dayKey, ...mergeSummaries(hours), ...(presence ? { presence } : {}), updatedAt: now.toISOString() });
}

/**
 * Re-computes the current and previous IST hour (and their days) for every device.
 * Locally this runs every minute; in AWS a scheduled Lambda runs it every 5 minutes.
 */
export async function runRollup(stores: Stores, now: Date): Promise<{ devices: number }> {
  const hourKeys = [istHourKey(new Date(now.getTime() - 3600_000)), istHourKey(now)];
  const dayKeys = [...new Set(hourKeys.map((h) => istDayKey(istHourStart(h))))];
  const sites = await stores.sites.list();
  let devices = 0;
  for (const site of sites) {
    for (const { device } of await stores.devices.listBySite(site.id)) {
      const silent = OFFLINE_MULTIPLIER * expectedIntervalAt(device, now);
      for (const h of hourKeys) await rollupHour(stores, device.id, h, now, silent);
      for (const d of dayKeys) await rollupDay(stores, device.id, d, now, silent);
      devices++;
    }
  }
  return { devices };
}

