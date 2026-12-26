import { describe, expect, it } from 'vitest';
import {
  divHalfUp, energyChargePaise, financialYear, formatRupees, gstPaise, istMonthStart, kwhToWh, monthDayKeys, nextMonthKey, prevMonthKey, rupeesInWords,
} from '@kgp/shared';
import { DEFAULT_TARIFF, invoiceNumber, tariffFor, totalsOf } from '../src/domain/billing.ts';
import { csvCell } from '../src/domain/audit-log.ts';
import { measure, type DaySummary } from '../src/domain/metering.ts';
import { mergeSummaries, summarizeRows } from '../src/domain/rollup.ts';
import type { MetricSummary, TelemetryRow } from '../src/store/telemetry.ts';

/** A day summary from readings of one metric at given IST hours. */
function day(dayKey: string, readings: [number, number][]): MetricSummary {
  const rows: TelemetryRow[] = readings.map(([h, v]) => {
    const at = new Date(Date.parse(`${dayKey}T00:00:00Z`) - 330 * 60_000 + h * 3600_000).toISOString();
    return { deviceId: 'd', at, receivedAt: at, values: { e: v } };
  });
  return summarizeRows(rows).metrics.e!;
}
const monthOf = (month: string, fill: (day: string, i: number) => MetricSummary | undefined): DaySummary[] =>
  monthDayKeys(month).map((d, i) => ({ day: d, s: fill(d, i) }));

describe('money in whole paise', () => {
  it('rounds half up and never uses floating point for money', () => {
    expect(divHalfUp(5, 2)).toBe(3);
    expect(divHalfUp(4, 2)).toBe(2);
    expect(divHalfUp(1, 3)).toBe(0);
    expect(() => divHalfUp(1.5, 2)).toThrow();
    // 1.234 kWh at ₹7.50 = ₹9.255 → 926 paise (half up)
    expect(energyChargePaise(1234, 750)).toBe(926);
    expect(energyChargePaise(0, 750)).toBe(0);
    expect(kwhToWh(1234.56)).toBe(1234560);
    expect(kwhToWh(0.1 + 0.2)).toBe(300);
    expect(gstPaise(10000, 1800)).toBe(1800);
    expect(gstPaise(5, 1800)).toBe(1);
  });

  it('formats rupees the Indian way and in words', () => {
    expect(formatRupees(12345678)).toBe('₹1,23,456.78');
    expect(rupeesInWords(250000)).toBe('Rupees Two Thousand Five Hundred Only');
    expect(rupeesInWords(1234567890)).toBe('Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Ninety Paise Only');
    expect(rupeesInWords(5)).toBe('Rupees Zero and Five Paise Only');
  });

  it('totals only lines that are billed, as the sum of the lines', () => {
    const line = (included: boolean, energyPaise: number) => ({ included, energyPaise, fixedPaise: 2500, gstPaise: 0, totalPaise: energyPaise + 2500, usageWh: 1000 }) as never;
    expect(totalsOf([line(true, 100), line(false, 0), line(true, 51)])).toEqual({ usageWh: 2000, energyPaise: 151, fixedPaise: 5000, gstPaise: 0, totalPaise: 5151 });
  });
});

describe('months, financial years and tariffs', () => {
  it('IST month bounds and neighbours', () => {
    expect(istMonthStart('2026-11').toISOString()).toBe('2026-10-31T18:30:00.000Z');
    expect(nextMonthKey('2026-12')).toBe('2027-01');
    expect(prevMonthKey('2026-01')).toBe('2025-12');
    expect(monthDayKeys('2028-02')).toHaveLength(29);
  });

  it('financial year turns over on 1 April IST', () => {
    expect(financialYear(new Date('2027-03-31T18:29:59Z'))).toBe('2026-27');
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28');
    expect(invoiceNumber('KGP/{fy}/{seq}', '2026-27', 7)).toBe('KGP/2026-27/0007');
  });

  it('the tariff in force on the 1st applies to the whole month; old versions stay', () => {
    const t = (effectiveFrom: string, rate: number) => ({ ...DEFAULT_TARIFF, id: effectiveFrom, effectiveFrom, ratePaisePerKwh: rate, builtIn: false });
    const list = [t('2026-10-01', 800), t('2027-01-01', 900)];
    expect(tariffFor(list, '2026-09').id).toBe('default');
    expect(tariffFor(list, '2026-11').ratePaisePerKwh).toBe(800);
    expect(tariffFor(list, '2027-01').ratePaisePerKwh).toBe(900);
  });
});

describe('rollup keeps rises and drops', () => {
  it('counts steps inside a bucket and across merged buckets', () => {
    const a = day('2026-11-01', [[1, 10], [2, 12], [3, 0.05], [4, 3]]);
    expect(a.rise).toBeCloseTo(2 + 2.95);
    expect(a.drops).toBe(1);
    expect(a.zeroDrops).toBe(1);
    const b = day('2026-11-02', [[1, 2], [2, 4]]);
    const m = mergeSummaries([
      { deviceId: 'd', bucket: '2026-11-02', messageCount: 2, metrics: { e: b }, updatedAt: '' },
      { deviceId: 'd', bucket: '2026-11-01', messageCount: 4, metrics: { e: a }, updatedAt: '' },
    ]).metrics.e!;
    // 3 → 2 between the days is a drop that does not reach zero
    expect(m.drops).toBe(2);
    expect(m.zeroDrops).toBe(1);
    expect(m.rise).toBeCloseTo(4.95 + 2);
  });
});

describe('measuring a month (consumption meter)', () => {
  const steady = (d: string, i: number) => day(d, [[0.5, 100 + i * 10], [23.5, 100 + i * 10 + 9.5]]);

  it('usage is closing minus opening, with the opening taken from the day before the month', () => {
    const prev = day('2026-10-31', [[22, 90], [23.9, 95.5]]);
    const m = measure('consumption', prev, monthOf('2026-11', steady));
    expect(m.openingKwh).toBe(95.5);
    expect(m.closingKwh).toBe(100 + 29 * 10 + 9.5);
    expect(m.usageWh).toBe(kwhToWh(399.5 - 95.5));
    expect(m.flags).toEqual([]);
  });

  it('readings either side of midnight on the 1st go to the right month', () => {
    // 23:59 IST on 31 Oct belongs to October; 00:01 IST on 1 Nov to November.
    const prev = day('2026-10-31', [[23.98, 50]]);
    const nov = monthOf('2026-11', (d, i) => (i === 0 ? day(d, [[0.02, 50.2], [23, 60]]) : day(d, [[12, 60]])));
    const m = measure('consumption', prev, nov);
    expect(m.usageWh).toBe(10000);
  });

  it('flags a missing opening instead of guessing it', () => {
    const m = measure('consumption', undefined, monthOf('2026-11', (d, i) => (i < 4 ? undefined : steady(d, i))));
    expect(m.flags.map((f) => f.code)).toEqual(['late_start']);
    expect(m.openingKwh).toBe(140);
    expect(m.flags[0]!.text).toMatch(/5 Nov/);
  });

  it('flags missing readings at the end of the month', () => {
    const prev = day('2026-10-31', [[23, 95]]);
    const m = measure('consumption', prev, monthOf('2026-11', (d, i) => (i >= 27 ? undefined : steady(d, i))));
    expect(m.flags.map((f) => f.code)).toEqual(['early_end']);
    expect(m.flags[0]!.text).toMatch(/27 Nov/);
  });

  it('gaps between good readings are a note, not a problem: the register covers them', () => {
    const prev = day('2026-10-31', [[23, 95]]);
    const m = measure('consumption', prev, monthOf('2026-11', (d, i) => (i >= 10 && i < 13 ? undefined : steady(d, i))));
    expect(m.flags).toEqual([]);
    expect(m.notes[0]).toMatch(/11 Nov, 12 Nov, 13 Nov/);
    expect(m.usageWh).toBe(kwhToWh(399.5 - 95));
  });

  it('flags a meter reset and shows only the measured rises', () => {
    const prev = day('2026-10-31', [[23, 1000]]);
    const nov = monthOf('2026-11', (d, i) => (i === 10 ? day(d, [[1, 1100], [12, 1105], [13, 0.2], [23, 4]]) : i < 10 ? day(d, [[12, 1000 + i * 10]]) : day(d, [[12, 4 + (i - 10)]])));
    const m = measure('consumption', prev, nov);
    expect(m.flags.map((f) => f.code)).toEqual(['meter_reset']);
    // closing − opening would be negative; the rises are counted instead and flagged
    expect(m.usageWh).toBeGreaterThan(0);
    expect(m.closingKwh).toBe(4 + 19);
  });

  it('no readings at all: nothing measured, flagged', () => {
    const m = measure('consumption', undefined, monthOf('2026-11', () => undefined));
    expect(m.usageWh).toBeNull();
    expect(m.flags.map((f) => f.code)).toEqual(['no_data']);
  });
});

describe('measuring sessions (EV) and generation (solar)', () => {
  it('EV: the sum of each session, sessions end at zero', () => {
    const nov = monthOf('2026-11', (d) => day(d, [[7, 0], [8, 3.7], [9, 7.4], [10, 0], [16, 0], [17, 3.7], [18, 0]]));
    const m = measure('sessions', day('2026-10-31', [[23, 0]]), nov);
    expect(m.usageWh).toBe(30 * 11100);
    expect(m.flags).toEqual([]);
  });

  it('EV: a fall that does not reach zero is unclear and flagged', () => {
    const nov = monthOf('2026-11', (d, i) => day(d, i === 3 ? [[7, 0], [8, 5], [9, 2]] : [[7, 0], [8, 1], [9, 0]]));
    const m = measure('sessions', undefined, nov);
    expect(m.flags.map((f) => f.code)).toEqual(['unclear_drop']);
  });

  it('solar: each day’s total, resetting at night, and missing days flagged', () => {
    const nov = monthOf('2026-11', (d, i) => (i === 5 ? undefined : day(d, [[5, 0], [12, 10], [18, 20.5]])));
    const m = measure('generation', day('2026-10-31', [[18, 19]]), nov);
    expect(m.usageWh).toBe(29 * 20500);
    expect(m.flags.map((f) => f.code)).toEqual(['missing_days']);
  });
});

describe('CSV safety', () => {
  it('neutralises formulas in names', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2+3')).toBe(`"'-2+3"`);
  });
});
