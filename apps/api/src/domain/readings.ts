import { istDayKey, istDayStart, istHourKey, istHourStart, type ReadingPoint, type ReadingsResponse } from '@kgp/shared';
import type { Stores } from '../store/index.ts';

export type Resolution = 'auto' | 'raw' | 'hour' | 'day';

const MAX_RAW_POINTS = 1500;
const BUCKETED_POINTS = 720;

export function pickResolution(from: Date, to: Date, requested: Resolution): 'raw' | 'hour' | 'day' {
  if (requested !== 'auto') return requested;
  const span = to.getTime() - from.getTime();
  if (span <= 48 * 3600_000) return 'raw';
  if (span <= 62 * 24 * 3600_000) return 'hour';
  return 'day';
}

/** Averages raw points into equal time buckets, keeping min and max so spikes stay visible. */
export function bucketPoints(points: { t: string; v: number }[], from: Date, to: Date, buckets: number): ReadingPoint[] {
  const span = to.getTime() - from.getTime();
  const size = span / buckets;
  const acc = new Map<number, { sum: number; n: number; min: number; max: number }>();
  for (const p of points) {
    const i = Math.min(buckets - 1, Math.floor((Date.parse(p.t) - from.getTime()) / size));
    const a = acc.get(i);
    if (!a) acc.set(i, { sum: p.v, n: 1, min: p.v, max: p.v });
    else { a.sum += p.v; a.n++; a.min = Math.min(a.min, p.v); a.max = Math.max(a.max, p.v); }
  }
  return [...acc.entries()].sort((a, b) => a[0] - b[0]).map(([i, a]) => ({
    t: new Date(from.getTime() + (i + 0.5) * size).toISOString(), v: a.sum / a.n, min: a.min, max: a.max,
  }));
}

export async function getReadings(stores: Stores, deviceId: string, metric: string, from: Date, to: Date, requested: Resolution): Promise<ReadingsResponse> {
  const resolution = pickResolution(from, to, requested);
  let points: ReadingPoint[];
  if (resolution === 'raw') {
    const rows = await stores.telemetry.range(deviceId, from.toISOString(), to.toISOString(), metric);
    const raw = rows
      .map((r) => ({ t: r.at, v: r.values[metric] }))
      .filter((p): p is { t: string; v: number } => typeof p.v === 'number')
      .sort((a, b) => (a.t < b.t ? -1 : 1));
    points = raw.length > MAX_RAW_POINTS ? bucketPoints(raw, from, to, BUCKETED_POINTS) : raw;
  } else if (resolution === 'hour') {
    const items = await stores.summaries.range('H', deviceId, istHourKey(from), istHourKey(to));
    points = items.flatMap((it) => {
      const m = it.metrics[metric];
      return m ? [{ t: new Date(istHourStart(it.bucket).getTime() + 1800_000).toISOString(), v: m.sum / m.count, min: m.min, max: m.max }] : [];
    });
  } else {
    const items = await stores.summaries.range('D', deviceId, istDayKey(from), istDayKey(to));
    points = items.flatMap((it) => {
      const m = it.metrics[metric];
      return m ? [{ t: new Date(istDayStart(it.bucket).getTime() + 12 * 3600_000).toISOString(), v: m.sum / m.count, min: m.min, max: m.max }] : [];
    });
  }
  return { deviceId, metric, resolution, from: from.toISOString(), to: to.toISOString(), points };
}
