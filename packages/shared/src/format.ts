import { TIME_ZONE } from './time.ts';

const numberFormats = new Map<number, Intl.NumberFormat>();

/** Indian digit grouping (12,34,567.8). */
export function formatNumber(value: number, decimals = 0): string {
  let f = numberFormats.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('en-IN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    numberFormats.set(decimals, f);
  }
  return f.format(value);
}

/** The zone times are shown in (Settings, Organisation). Days in reports, bills and schedules stay in India time. */
let dateTime = makeDateTime(TIME_ZONE);
let timeOnly = makeTimeOnly(TIME_ZONE);
export let displayZone = TIME_ZONE as string;
export function setDisplayZone(zone: string): void {
  if (zone === displayZone) return;
  dateTime = makeDateTime(zone);
  timeOnly = makeTimeOnly(zone);
  displayZone = zone;
}
/** "IST" for India, otherwise the zone's own short name. */
export function zoneLabel(): string {
  if (displayZone === TIME_ZONE) return 'IST';
  return new Intl.DateTimeFormat('en-GB', { timeZone: displayZone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? displayZone;
}

function makeDateTime(timeZone: string) { return new Intl.DateTimeFormat('en-IN', {
  timeZone, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
}); }
function makeTimeOnly(timeZone: string) { return new Intl.DateTimeFormat('en-IN', { timeZone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }); }

export function formatDateTime(iso: string | Date): string {
  return dateTime.format(typeof iso === 'string' ? new Date(iso) : iso);
}

export function formatTime(iso: string | Date): string {
  return timeOnly.format(typeof iso === 'string' ? new Date(iso) : iso);
}

/** "8 s ago", "4 min ago", "3 h ago", "2 days ago". */
export function formatAgo(iso: string | undefined | null, now: Date): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.floor(h / 24)} days ago`;
}
