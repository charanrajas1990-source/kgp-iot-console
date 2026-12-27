import { useState } from 'react';
import { eventsOn, addDays, istClock, istDate, periodProblems, periodText, scheduleSummary, type Confirmation, type FleetDevice, type Period, type ScheduleListDto, type TimeSpec } from '@kgp/shared';
import { api, ApiError } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { DaysField, PeriodField, periodOf, TimeField } from './ScheduleFields.tsx';

type Row = ScheduleListDto['schedules'][number];
export interface Times extends Period { days: number[]; on: TimeSpec; off: TimeSpec }

/** The schedule made for this one device, if there is one. */
export const ownSchedule = (list: ScheduleListDto | null, deviceId: string): Row | undefined => list?.schedules.find((s) => s.target.kind === 'device' && s.target.deviceId === deviceId);
export const startTimes = (own?: Row): Times => (own ? { days: own.days, on: own.on, off: own.off, ...periodOf(own) } : { days: [0, 1, 2, 3, 4, 5, 6], on: { kind: 'fixed', time: '18:00' }, off: { kind: 'fixed', time: '06:00' } });

/** What the times mean for the device right now: the last switch that has passed, today or yesterday. */
export function stateNow(v: Times, d: FleetDevice): 'on' | 'off' | null {
  const now = new Date();
  const pos = d.lat !== undefined && d.lng !== undefined ? { lat: d.lat, lng: d.lng } : undefined;
  const today = istDate(now);
  try { return [...eventsOn({ ...v, exceptions: [] }, addDays(today, -1), pos), ...eventsOn({ ...v, exceptions: [] }, today, pos)].filter((e) => e.at <= now).at(-1)?.action ?? null; } catch { return null; }
}

export function checkTimes(v: Times): string[] {
  const e: string[] = [];
  if ([v.on, v.off].some((x) => x.kind === 'fixed' && !x.time)) e.push(t('atTimesMissing'));
  if (!v.days.length) e.push(t('schedDaysMissing'));
  if ((v.from !== undefined || v.until !== undefined) && (!v.from || !v.until)) e.push(t('atDatesMissing'));
  else e.push(...periodProblems({ ...periodOf(v), days: v.days }, istDate(new Date())));
  return e;
}

export async function saveTimes(d: FleetDevice, own: Row | undefined, v: Times, confirm: Confirmation): Promise<string> {
  const problems = checkTimes(v);
  if (problems.length) throw new ApiError(400, 'INVALID_INPUT', problems[0]!, problems);
  const body = { name: own?.name ?? `${d.name}: own times`.slice(0, 80), target: { kind: 'device', deviceId: d.id }, days: v.days, on: v.on, off: v.off, exceptions: own?.exceptions ?? [], enabled: true, ...periodOf(v), confirm };
  const r = await api<{ id: string }>(own ? 'PUT' : 'POST', own ? `/schedules/${own.id}` : '/schedules', body);
  return r.id;
}

export function TimesFields({ id, value, onChange, d, applies }: { id: string; value: Times; onChange: (v: Times) => void; d: FleetDevice; /** It is or will be in Auto, so the times count now. */ applies: boolean }) {
  const now = applies && !checkTimes(value).length ? stateNow(value, d) : null;
  return (
    <div className="form times-form">
      <div className="times-pair">
        <TimeField id={`${id}-on`} label={t('schedOn')} value={value.on} onChange={(on) => onChange({ ...value, on })} />
        <TimeField id={`${id}-off`} label={t('schedOff')} value={value.off} onChange={(off) => onChange({ ...value, off })} />
      </div>
      <DaysField value={value.days} onChange={(days) => onChange({ ...value, days })} />
      <PeriodField id={id} value={value} onChange={(p) => { const { from: _f, until: _u, ...rest } = value; onChange({ ...rest, ...p }); }} />
      <p className="info-box" role="status">{[scheduleSummary(value), periodText(periodOf(value))].filter(Boolean).join(', ')}.{now && <> {t(now === 'on' ? 'atNowOn' : 'atNowOff', { time: istClock(new Date()) })}</>}</p>
    </div>
  );
}
