/**
 * Schedules (scope 1.8, DEV-16/17), sunrise and sunset, device families and reporting intervals
 * (scope 1.9, DEV-19). Pure functions, shared by the server (which runs schedules) and the browser
 * (which shows them). All times of day are India time (IST, UTC+5:30, no daylight saving).
 */

const IST_MS = 330 * 60_000;
const DAY_MS = 86_400_000;

// ---------------------------------------------------------------- sunrise and sunset

/**
 * Sunrise and sunset for a date (yyyy-mm-dd, IST) at a place, as UTC instants. NOAA's method,
 * accurate to about a minute at Indian latitudes. Undefined where the sun does not rise or set.
 */
export function sunTimes(date: string, lat: number, lng: number): { sunrise: Date; sunset: Date } | undefined {
  const rad = Math.PI / 180;
  const noonUtc = Date.parse(`${date}T12:00:00Z`) - lng / 360 * DAY_MS;
  const jd = noonUtc / DAY_MS + 2440587.5;
  const n = jd - 2451545.0;
  const meanAnomaly = (357.5291 + 0.98560028 * n) % 360;
  const center = 1.9148 * Math.sin(meanAnomaly * rad) + 0.02 * Math.sin(2 * meanAnomaly * rad) + 0.0003 * Math.sin(3 * meanAnomaly * rad);
  const eclipticLng = (meanAnomaly + center + 180 + 102.9372) % 360;
  const transit = 2451545.0 + n + 0.0053 * Math.sin(meanAnomaly * rad) - 0.0069 * Math.sin(2 * eclipticLng * rad);
  const declination = Math.asin(Math.sin(eclipticLng * rad) * Math.sin(23.4397 * rad));
  const cosH = (Math.sin(-0.833 * rad) - Math.sin(lat * rad) * Math.sin(declination)) / (Math.cos(lat * rad) * Math.cos(declination));
  if (cosH < -1 || cosH > 1) return undefined;
  const h = Math.acos(cosH) / rad / 360;
  const toDate = (j: number) => new Date((j - 2440587.5) * DAY_MS);
  return { sunrise: toDate(transit - h), sunset: toDate(transit + h) };
}

// ---------------------------------------------------------------- IST helpers

/** yyyy-mm-dd in IST for an instant. */
export function istDate(at: Date | number): string {
  return new Date((typeof at === 'number' ? at : at.getTime()) + IST_MS).toISOString().slice(0, 10);
}

/** Day of the week in IST: 0 Monday … 6 Sunday. */
export function istWeekday(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** The UTC instant of hh:mm on an IST date. */
export function istInstant(date: string, hhmm: string): Date {
  return new Date(Date.parse(`${date}T${hhmm}:00Z`) - IST_MS);
}

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** "6:05 PM" in IST. */
export function istClock(at: Date): string {
  const d = new Date(at.getTime() + IST_MS);
  const h = d.getUTCHours();
  const m = String(d.getUTCMinutes()).padStart(2, '0');
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'AM' : 'PM'}`;
}

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

// ---------------------------------------------------------------- schedules

/** A time of day: fixed, or sunrise/sunset moved by a number of minutes (negative = earlier). */
export type TimeSpec =
  | { kind: 'fixed'; time: string }
  | { kind: 'sunrise' | 'sunset'; offsetMin: number };

export type ScheduleTarget =
  | { kind: 'device'; deviceId: string }
  | { kind: 'type'; typeKey: string; siteId?: string }
  | { kind: 'site'; siteId: string };

/** A date the schedule does not follow its usual times: skipped, or with other times (festivals). */
export interface ScheduleException {
  date: string;
  /** Without on/off the schedule does nothing that day. */
  on?: TimeSpec;
  off?: TimeSpec;
  note?: string;
}

export interface ScheduleShape {
  name: string;
  target: ScheduleTarget;
  /** 0 Monday … 6 Sunday. */
  days: number[];
  on: TimeSpec;
  off: TimeSpec;
  exceptions: ScheduleException[];
  enabled: boolean;
  /** First and last day it applies (yyyy-mm-dd, India), both included. Left out: from now on, and until changed. */
  from?: string;
  until?: string;
}

export interface ScheduleDto extends ScheduleShape {
  id: string;
  /** Plain words for the target, e.g. "Street Light at Bhimavaram". */
  targetText: string;
  deviceCount: number;
  vendor?: string;
  updatedAt: string;
  updatedByName: string;
}

/** A switching moment for one day: the instant and what happens. */
export interface ScheduleEvent {
  at: Date;
  action: 'on' | 'off';
  /** The schedule day it belongs to: an OFF in the morning belongs to the evening before. */
  day: string;
}

export type Period = Pick<ScheduleShape, 'from' | 'until'>;
export const inPeriod = (s: Period, date: string): boolean => (!s.from || date >= s.from) && (!s.until || date <= s.until);

const dayMonth = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const dayText = (d: string) => dayMonth.format(new Date(`${d}T00:00:00Z`));
/** "1 Jan 2027 to 5 Jan 2027", "until 5 Jan 2027", or nothing when it always applies. */
export function periodText(s: Period): string {
  if (s.from && s.until) return s.from === s.until ? `on ${dayText(s.from)}` : `${dayText(s.from)} to ${dayText(s.until)}`;
  return s.until ? `until ${dayText(s.until)}` : s.from ? `from ${dayText(s.from)}` : '';
}
export function periodProblems(s: Period & { days?: number[]; enabled?: boolean }, today: string): string[] {
  const real = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);
  if ((s.from !== undefined && !real(s.from)) || (s.until !== undefined && !real(s.until))) return ['Choose real dates for the period.'];
  if (s.from && s.until && s.from > s.until) return ['The first day of the period must not be after the last day.'];
  if (s.until && s.enabled !== false && s.until < today) return ['The period is over already. Choose a later last day.'];
  if (s.from && s.until && s.days?.length) {
    for (let d = s.from, i = 0; d <= s.until && i < 7; d = addDays(d, 1), i++) if (s.days.includes(istWeekday(d))) return [];
    return ['None of the chosen days of the week falls in this period.'];
  }
  return [];
}

export function resolveTime(spec: TimeSpec, date: string, pos: { lat: number; lng: number } | undefined): Date | undefined {
  if (spec.kind === 'fixed') return istInstant(date, spec.time);
  if (!pos) return undefined;
  const sun = sunTimes(date, pos.lat, pos.lng);
  if (!sun) return undefined;
  return new Date((spec.kind === 'sunrise' ? sun.sunrise : sun.sunset).getTime() + spec.offsetMin * 60_000);
}

/**
 * The ON and OFF moments a schedule causes on one IST date. An OFF earlier in the day than the ON
 * (street lights: ON at sunset, OFF at sunrise) belongs to the night that started the day before,
 * so it is listed on this date only when yesterday was a schedule day.
 */
export function eventsOn(s: Pick<ScheduleShape, 'days' | 'on' | 'off' | 'exceptions'> & Period, date: string, pos?: { lat: number; lng: number }): ScheduleEvent[] {
  const plan = (d: string) => {
    if (!inPeriod(s, d)) return undefined;
    const ex = s.exceptions.find((e) => e.date === d);
    if (ex) return ex.on && ex.off ? { on: ex.on, off: ex.off } : undefined;
    return s.days.includes(istWeekday(d)) ? { on: s.on, off: s.off } : undefined;
  };
  const out: ScheduleEvent[] = [];
  const today = plan(date);
  if (today) {
    const on = resolveTime(today.on, date, pos);
    const off = resolveTime(today.off, date, pos);
    if (on) out.push({ at: on, action: 'on', day: date });
    // OFF after ON the same day; otherwise it falls on the next morning (handled from that date).
    if (off && on && off > on) out.push({ at: off, action: 'off', day: date });
    if (off && !on) out.push({ at: off, action: 'off', day: date });
  }
  const yesterday = addDays(date, -1);
  const prev = plan(yesterday);
  if (prev) {
    const on = resolveTime(prev.on, yesterday, pos);
    const offSameDay = resolveTime(prev.off, yesterday, pos);
    if (on && offSameDay && offSameDay <= on) {
      const off = resolveTime(prev.off, date, pos);
      if (off) out.push({ at: off, action: 'off', day: yesterday });
    }
  }
  return out.sort((a, b) => a.at.getTime() - b.at.getTime());
}

export function timeSpecText(spec: TimeSpec, at?: Date): string {
  if (spec.kind === 'fixed') {
    const [h, m] = spec.time.split(':').map(Number) as [number, number];
    return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
  }
  const base = spec.kind === 'sunset' ? 'sunset' : 'sunrise';
  const shift = spec.offsetMin === 0 ? base : `${Math.abs(spec.offsetMin)} min ${spec.offsetMin > 0 ? 'after' : 'before'} ${base}`;
  return at ? `${shift} (${istClock(at)})` : shift;
}

/** "Auto: ON 6:00 PM, OFF 6:00 AM" (scope 1.8). */
export function scheduleSummary(s: Pick<ScheduleShape, 'on' | 'off'>, date?: string, pos?: { lat: number; lng: number }): string {
  const on = date ? resolveTime(s.on, date, pos) : undefined;
  const off = date ? resolveTime(s.off, date, pos) : undefined;
  return `ON ${timeSpecText(s.on, on)}, OFF ${timeSpecText(s.off, off)}`;
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export function timeSpecProblems(spec: unknown, label: string): string[] {
  const s = spec as TimeSpec | undefined;
  if (!s || typeof s !== 'object') return [`Choose the ${label} time.`];
  if (s.kind === 'fixed') return typeof s.time === 'string' && HHMM.test(s.time) ? [] : [`Write the ${label} time as hh:mm, for example 18:30.`];
  if (s.kind === 'sunrise' || s.kind === 'sunset') {
    return Number.isInteger(s.offsetMin) && Math.abs(s.offsetMin) <= 180 ? [] : [`The ${label} shift must be a whole number of minutes, at most 180 before or after.`];
  }
  return [`Choose the ${label} time.`];
}

// ---------------------------------------------------------------- families and reporting intervals

export type Family = 'power' | 'water' | 'environment' | 'safety' | 'agriculture' | 'urban' | 'industrial' | 'gateways';

export const FAMILY_LABELS: Record<Family, string> = {
  power: 'Power & Energy', water: 'Water', environment: 'Environment', safety: 'Safety',
  agriculture: 'Agriculture', urban: 'Urban & Mobility', industrial: 'Industrial', gateways: 'Gateways & Buildings',
};

/** The 8 families of scope 1.4, with the types of the newer prototype placed among them. */
export const TYPE_FAMILY: Record<string, Family> = {
  street_light: 'power', smart_meter: 'power', solar: 'power', ev_charger: 'power', generator_monitor: 'power',
  tank: 'water', water_quality: 'water', water_flow_meter: 'water',
  air_quality: 'environment', weather_station: 'environment', rain_wind: 'environment',
  gas_leak: 'safety', smoke_detector: 'safety', fire_alarm_gateway: 'safety',
  soil_moisture: 'agriculture', irrigation_valve: 'agriculture', agri_controller: 'agriculture', irrigation_controller: 'agriculture',
  traffic: 'urban', parking: 'urban', dustbin: 'urban', gps_tracker: 'urban',
  motor: 'industrial', industrial_machine: 'industrial', machine_monitor_unit: 'industrial',
  building_gateway: 'gateways', cctv_gateway: 'gateways', fleet_gateway: 'gateways', smart_home: 'gateways',
  dist_transformer: 'power', transformer_temp: 'power', power_quality: 'power', wind_turbine: 'power',
  water_leak: 'water', chlorine_sensor: 'water', pipeline_monitor: 'water', reservoir_monitor: 'water', canal_level: 'water', groundwater_sensor: 'water',
  road_weather: 'environment',
  radiation_monitor: 'safety', flood_sensor: 'safety', industrial_safety: 'safety',
  crop_env: 'agriculture', livestock_env: 'agriculture',
  anpr_camera: 'urban', redlight_camera: 'urban', speed_camera: 'urban', pa_system: 'urban', smart_toilet: 'urban', public_wifi: 'urban', digital_display: 'urban',
  passenger_counter: 'urban', waste_avl: 'urban', waste_station: 'urban', smart_compost: 'urban', health_atm: 'urban',
  asset_tracker: 'industrial', scada_gateway: 'industrial', cold_storage: 'industrial',
  datacenter_env: 'gateways', video_doorphone: 'gateways', visitor_management: 'gateways', attendance_device: 'gateways', satellite_iot: 'gateways',
};

/**
 * Two reporting speeds (scope 1.9). `liveFrom`–`liveTo` is the window for the live interval (it may
 * cross midnight); outside it the idle interval applies. Without a window the live interval always
 * applies.
 */
export interface IntervalPlan {
  liveSec: number;
  idleSec: number;
  liveFrom?: string;
  liveTo?: string;
}

/** Starting values from scope 1.9 ("to be finalised in the review of this phase"). */
export const FAMILY_INTERVALS: Record<Family, IntervalPlan> = {
  power: { liveSec: 30, idleSec: 1800 },
  water: { liveSec: 60, idleSec: 900 },
  environment: { liveSec: 300, idleSec: 1800 },
  safety: { liveSec: 30, idleSec: 300 },
  agriculture: { liveSec: 300, idleSec: 1800 },
  urban: { liveSec: 60, idleSec: 900 },
  industrial: { liveSec: 30, idleSec: 300 },
  gateways: { liveSec: 60, idleSec: 900 },
};

export const INTERVAL_RANGE = { min: 5, max: 86_400 };

/** Whether the live window holds at an instant. */
export function inLiveWindow(plan: IntervalPlan, at: Date): boolean {
  if (!plan.liveFrom || !plan.liveTo) return true;
  const d = new Date(at.getTime() + IST_MS);
  const now = d.getUTCHours() * 60 + d.getUTCMinutes();
  const [fh, fm] = plan.liveFrom.split(':').map(Number) as [number, number];
  const [th, tm] = plan.liveTo.split(':').map(Number) as [number, number];
  const from = fh * 60 + fm;
  const to = th * 60 + tm;
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

/** The interval that applies now; Live view (faster for a few minutes) wins while it lasts. */
export function currentInterval(plan: IntervalPlan, at: Date, liveViewUntil?: string, liveViewSec = 5): number {
  if (liveViewUntil && Date.parse(liveViewUntil) > at.getTime()) return Math.min(liveViewSec, plan.liveSec);
  return inLiveWindow(plan, at) ? plan.liveSec : plan.idleSec;
}

export function intervalPlanProblems(p: Partial<IntervalPlan>): string[] {
  const e: string[] = [];
  const ok = (n: unknown) => Number.isInteger(n) && (n as number) >= INTERVAL_RANGE.min && (n as number) <= INTERVAL_RANGE.max;
  if (!ok(p.liveSec)) e.push(`The live interval must be a whole number of seconds from ${INTERVAL_RANGE.min} to ${INTERVAL_RANGE.max}.`);
  if (!ok(p.idleSec)) e.push(`The idle interval must be a whole number of seconds from ${INTERVAL_RANGE.min} to ${INTERVAL_RANGE.max}.`);
  if (ok(p.liveSec) && ok(p.idleSec) && p.idleSec! < p.liveSec!) e.push('The idle interval cannot be shorter than the live interval.');
  if (Boolean(p.liveFrom) !== Boolean(p.liveTo)) e.push('Give both ends of the live window, or neither.');
  if (p.liveFrom && (!HHMM.test(p.liveFrom) || !HHMM.test(p.liveTo ?? ''))) e.push('Write the live window as hh:mm, for example 18:00 to 06:00.');
  return e;
}

export function secondsText(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${+(s / 3600).toFixed(1)} h`;
}

/** A device's two speeds. Without an idle interval it always reports at the live one. */
export function devicePlan(d: { expectedIntervalSec: number; idleIntervalSec?: number; liveFrom?: string; liveTo?: string }): IntervalPlan {
  return { liveSec: d.expectedIntervalSec, idleSec: d.idleIntervalSec ?? d.expectedIntervalSec, ...(d.liveFrom && d.liveTo ? { liveFrom: d.liveFrom, liveTo: d.liveTo } : {}) };
}

/**
 * How often a device should be heard from now, for online/offline. Right after the live window
 * opens, the last reading may still be from the idle speed, so the idle interval applies until a
 * whole idle interval has passed inside the window.
 */
export function expectedIntervalAt(d: { expectedIntervalSec: number; idleIntervalSec?: number; liveFrom?: string; liveTo?: string }, now: Date): number {
  const plan = devicePlan(d);
  if (plan.idleSec <= plan.liveSec) return plan.liveSec;
  return inLiveWindow(plan, now) && inLiveWindow(plan, new Date(now.getTime() - plan.idleSec * 1000)) ? plan.liveSec : plan.idleSec;
}
