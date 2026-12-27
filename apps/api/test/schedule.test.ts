/** Scope 1.8 and 1.9 rules without a server: sun times, nights over midnight, exceptions, live windows. */
import { describe, expect, it } from 'vitest';
import { currentInterval, eventsOn, expectedIntervalAt, intervalPlanProblems, istClock, periodProblems, periodText, sunTimes, type TimeSpec } from '@kgp/shared';

const BVRM = { lat: 16.5449, lng: 81.5212 };
const at = (h: string): TimeSpec => ({ kind: 'fixed', time: h });
const all = [0, 1, 2, 3, 4, 5, 6];
const show = (e: { at: Date; action: string }[]) => e.map((x) => `${x.action} ${istClock(x.at)}`);

describe('schedules', () => {
  it('sunset comes later in June than in December at Bhimavaram', () => {
    const jun = sunTimes('2026-06-21', BVRM.lat, BVRM.lng)!;
    const dec = sunTimes('2026-12-21', BVRM.lat, BVRM.lng)!;
    expect(istClock(jun.sunset)).toMatch(/^6:3\d PM$/);
    expect(istClock(dec.sunset)).toMatch(/^5:3\d PM$/);
  });
  it('an OFF earlier than the ON belongs to the next morning', () => {
    const s = { days: [0], on: at('18:00'), off: at('06:00'), exceptions: [] }; // Mondays
    expect(show(eventsOn(s, '2026-12-28'))).toEqual(['on 6:00 PM']);
    expect(show(eventsOn(s, '2026-12-29'))).toEqual(['off 6:00 AM']);
    expect(eventsOn(s, '2026-12-30')).toEqual([]);
  });
  it('an exception skips a date or changes its times', () => {
    const s = { days: all, on: at('09:00'), off: at('10:00'), exceptions: [{ date: '2027-01-14' }, { date: '2027-01-15', on: at('11:00'), off: at('12:00') }] };
    expect(eventsOn(s, '2027-01-14')).toEqual([]);
    expect(show(eventsOn(s, '2027-01-15'))).toEqual(['on 11:00 AM', 'off 12:00 PM']);
  });
  it('a period holds from its first to its last day, and its last night still ends', () => {
    const s = { days: all, on: at('18:00'), off: at('06:00'), exceptions: [], from: '2026-12-30', until: '2026-12-31' };
    expect(['2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'].map((d) => show(eventsOn(s, d))))
      .toEqual([[], ['on 6:00 PM'], ['off 6:00 AM', 'on 6:00 PM'], ['off 6:00 AM'], []]);
    expect(periodText(s)).toMatch(/30 Dec 2026 to 31 Dec 2026/);
    expect(periodProblems({ from: '2027-01-05', until: '2027-01-01' }, '2026-12-28')).toHaveLength(1);
    expect(periodProblems({ until: '2026-12-01' }, '2026-12-28')[0]).toMatch(/over already/);
    expect(periodProblems({ from: '2027-02-31' }, '2026-12-28')).toHaveLength(1);
    expect(periodProblems({ from: '2026-12-29', until: '2026-12-29', days: [0] }, '2026-12-28')[0]).toMatch(/None of the chosen days/); // a Tuesday
    expect(periodProblems({}, '2026-12-28')).toEqual([]);
  });
  it('a sunset shift moves the time, and without a place there is no sun time', () => {
    const s = (n: number) => ({ days: all, on: { kind: 'sunset' as const, offsetMin: n }, off: at('23:00'), exceptions: [] });
    const a = eventsOn(s(0), '2026-12-28', BVRM)[0]!.at.getTime();
    expect(eventsOn(s(-10), '2026-12-28', BVRM)[0]!.at.getTime()).toBe(a - 600_000);
    expect(show(eventsOn(s(0), '2026-12-28'))).toEqual(['off 11:00 PM']);
  });
});

describe('reporting speeds', () => {
  const plan = { liveSec: 30, idleSec: 600, liveFrom: '18:00', liveTo: '06:00' };
  const ist = (h: string) => new Date(`2026-12-28T${h}:00+05:30`);
  it('uses the live speed inside a window that passes midnight', () => {
    expect([ist('17:59'), ist('18:00'), ist('02:00'), ist('06:00')].map((d) => currentInterval(plan, d))).toEqual([600, 30, 30, 600]);
    expect(currentInterval(plan, ist('12:00'), ist('12:05').toISOString())).toBe(5);
  });
  it('does not call a device offline just after its window opens', () => {
    const d = { expectedIntervalSec: 30, idleIntervalSec: 600, liveFrom: '18:00', liveTo: '06:00' };
    expect(expectedIntervalAt(d, ist('18:02'))).toBe(600);
    expect(expectedIntervalAt(d, ist('18:15'))).toBe(30);
  });
  it('refuses an idle speed faster than live, and half a window', () => {
    expect(intervalPlanProblems({ liveSec: 60, idleSec: 30 })).toHaveLength(1);
    expect(intervalPlanProblems({ liveSec: 30, idleSec: 60, liveFrom: '18:00' }).length).toBeGreaterThan(0);
  });
});
