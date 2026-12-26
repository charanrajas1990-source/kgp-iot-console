/** Asia/Kolkata is UTC+05:30 all year (no daylight saving), so a fixed offset is exact. */
export const IST_OFFSET_MIN = 330;
export const TIME_ZONE = 'Asia/Kolkata';

function shifted(d: Date): Date {
  return new Date(d.getTime() + IST_OFFSET_MIN * 60_000);
}

/** IST hour bucket, e.g. 2026-12-26T13 */
export function istHourKey(d: Date): string {
  return shifted(d).toISOString().slice(0, 13);
}

/** IST day bucket, e.g. 2026-12-26 */
export function istDayKey(d: Date): string {
  return shifted(d).toISOString().slice(0, 10);
}

/** IST month bucket, e.g. 2026-12 */
export function istMonthKey(d: Date): string {
  return shifted(d).toISOString().slice(0, 7);
}

/** UTC instant at which an IST hour key starts. */
export function istHourStart(hourKey: string): Date {
  return new Date(Date.parse(`${hourKey}:00:00Z`) - IST_OFFSET_MIN * 60_000);
}

export function istDayStart(dayKey: string): Date {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) - IST_OFFSET_MIN * 60_000);
}

/** UTC instant at which an IST month (yyyy-mm) starts. */
export function istMonthStart(monthKey: string): Date {
  return new Date(Date.parse(`${monthKey}-01T00:00:00Z`) - IST_OFFSET_MIN * 60_000);
}

/** The month after yyyy-mm. */
export function nextMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number) as [number, number];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

export function prevMonthKey(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

/** Every IST day key in a month, in order. */
export function monthDayKeys(monthKey: string): string[] {
  const [y, m] = monthKey.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: days }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`);
}

export function dayBefore(dayKey: string): string {
  return new Date(Date.parse(`${dayKey}T00:00:00Z`) - 86400_000).toISOString().slice(0, 10);
}

/** Indian financial year (April to March) of an instant, e.g. "2026-27". */
export function financialYear(d: Date): string {
  const [y, m] = istMonthKey(d).split('-').map(Number) as [number, number];
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

/** "November 2026" */
export function monthLabel(monthKey: string): string {
  return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${monthKey}-01T00:00:00Z`));
}
