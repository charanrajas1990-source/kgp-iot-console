/**
 * Measuring energy for one device over one IST month, from daily summaries. Pure functions, so the
 * month-boundary, reset and missing-data rules are unit-tested without a database.
 *
 * - consumption (street lights, smart meters): a lifetime register. Usage = closing − opening, where
 *   opening is the last reading before the month and closing the last reading in it.
 * - sessions (EV chargers): `sessionEnergy` rises during a session and falls to zero after it.
 *   Usage = the sum of every rise in the month.
 * - generation (solar): `generated` is "today" and falls to zero each night. Reported the same way
 *   as sessions, never billed.
 *
 * Nothing is estimated. Anything that cannot be measured exactly is flagged for a person to review.
 */
import { kwhToWh, type BillingFlag, type EnergyRole } from '@kgp/shared';
import type { MetricSummary } from '../store/telemetry.ts';
import { STEP_EPSILON } from './rollup.ts';

export interface DaySummary { day: string; s?: MetricSummary }

export interface Measurement {
  openingKwh?: number;
  openingAt?: string;
  closingKwh?: number;
  closingAt?: string;
  usageWh: number | null;
  flags: BillingFlag[];
  notes: string[];
}

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));

const fmt = (kwh: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 }).format(kwh);

function listDays(days: string[]): string {
  const shown = days.slice(0, 4).map(dayLabel).join(', ');
  return days.length > 4 ? `${shown} and ${days.length - 4} more` : shown;
}

/** Drops seen in the data: inside days (from the summary) and between days (first vs previous last). */
function countDrops(prev: MetricSummary | undefined, days: MetricSummary[]): { drops: number; unclear: number; rise: number; detail: boolean } {
  let drops = 0; let unclear = 0; let rise = 0; let detail = true;
  let last = prev?.last;
  for (const s of days) {
    if (last !== undefined) {
      const d = s.first - last;
      if (d > STEP_EPSILON) rise += d;
      else if (d < -STEP_EPSILON) { drops++; if (s.first > Math.max(0.1, last * 0.02)) unclear++; }
    }
    if (s.rise === undefined) {
      detail = false;
      // Without step data, a minimum below the first value still proves a drop inside the day.
      if (s.min < s.first - STEP_EPSILON) { drops++; unclear++; }
      rise += Math.max(0, s.last - s.first);
    } else {
      rise += s.rise;
      drops += s.drops ?? 0;
      unclear += (s.drops ?? 0) - (s.zeroDrops ?? 0);
    }
    last = s.last;
  }
  return { drops, unclear, rise, detail };
}

/**
 * @param prev the day before the month (for the opening reading)
 * @param days every day of the month up to `throughDay` (the last day that counts; today for an
 *   unfinished month), in order, with or without data
 */
export function measure(role: EnergyRole, prev: MetricSummary | undefined, days: DaySummary[]): Measurement {
  const flags: BillingFlag[] = [];
  const notes: string[] = [];
  const withData = days.filter((d): d is { day: string; s: MetricSummary } => !!d.s);
  if (withData.length === 0) {
    flags.push({ code: 'no_data', text: 'No readings at all this month.' });
    return { usageWh: null, flags, notes };
  }
  const first = withData[0]!; const last = withData.at(-1)!;
  const missing = days.filter((d) => !d.s).map((d) => d.day);
  const summaries = withData.map((d) => d.s);

  if (role === 'consumption') {
    const opening = prev ? { kwh: prev.last, at: prev.lastAt } : { kwh: first.s.first, at: first.s.firstAt };
    const closing = { kwh: last.s.last, at: last.s.lastAt };
    if (!prev) {
      flags.push({ code: 'late_start', text: `No reading on the last day of the previous month, so the opening reading is the first one this month (${dayLabel(first.day)}). Usage before it is not counted.` });
    }
    const lastDay = days.at(-1)!.day;
    if (last.day !== lastDay) {
      flags.push({ code: 'early_end', text: `The last reading was on ${dayLabel(last.day)}. Usage after it is not counted.` });
    }
    const inner = missing.filter((d) => d < last.day && (!!prev || d > first.day));
    if (inner.length) notes.push(`No readings on ${listDays(inner)}. The meter register covers those days, so usage is still exact.`);
    const c = countDrops(prev, summaries);
    let usageWh: number | null = kwhToWh(closing.kwh) - kwhToWh(opening.kwh);
    if (c.drops > 0 || usageWh < 0) {
      // A lifetime register should never go down: the meter was reset or replaced.
      usageWh = Math.round(c.rise * 1000);
      flags.push({ code: 'meter_reset', text: `The meter reading went down ${c.drops > 1 ? `${c.drops} times` : 'once'} (reset or replaced). Only the measured rises are shown (${fmt(usageWh / 1000)} kWh); usage between the last reading before a drop and the drop is unknown.` });
    }
    return { openingKwh: opening.kwh, openingAt: opening.at, closingKwh: closing.kwh, closingAt: closing.at, usageWh, flags, notes };
  }

  // sessions and generation: sum of rises
  const c = countDrops(prev, summaries);
  if (missing.length) {
    flags.push({ code: 'missing_days', text: `No readings on ${listDays(missing)}. ${role === 'sessions' ? 'Charging' : 'Generation'} on those days is not counted.` });
  }
  if (c.unclear > 0) {
    flags.push({ code: 'unclear_drop', text: `The reading fell ${c.unclear > 1 ? `${c.unclear} times` : 'once'} without going to zero, so it is not clear where a ${role === 'sessions' ? 'session' : 'day'} ended. Only measured rises are counted.` });
  }
  return {
    openingKwh: prev?.last ?? first.s.first, openingAt: prev?.lastAt ?? first.s.firstAt,
    closingKwh: last.s.last, closingAt: last.s.lastAt,
    usageWh: Math.round(c.rise * 1000), flags, notes,
  };
}

/** Energy used in one day (for charts): rise of that day, including the step from the day before. */
export function dayRise(prev: MetricSummary | undefined, s: MetricSummary | undefined): number | null {
  if (!s) return null;
  return countDrops(prev, [s]).rise;
}
