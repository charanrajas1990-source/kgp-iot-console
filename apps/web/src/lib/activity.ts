import type { DeviceTypeDef } from '@kgp/shared';

/** What shows that a device is working, best first: the power it draws or gives, its speed, its flow, its current. */
const WORKING = ['load', 'power', 'rpm', 'flowRate', 'current'];

/** Working or not, from its own measurements. Null when this kind of device does not measure it, or has not sent it. */
export function activity(type: DeviceTypeDef, values: Record<string, number | string>): 'on' | 'off' | null {
  if (!type.controllable) return null;
  const seen = WORKING.filter((k) => type.metrics.some((m) => m.key === k)).map((k) => values[k]).filter((v): v is number => typeof v === 'number');
  return seen.length ? (seen.some((v) => v > 0) ? 'on' : 'off') : null;
}

const CLOCK = /(\d{1,2}):(\d{2}) ?([AP]M)/i;
const minutes = (m: RegExpMatchArray) => ((Number(m[1]) % 12) + (m[3]!.toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]);

/** The two times of "ON 6:00 PM, OFF 6:02 AM" and the hours between them; null when the text holds no such pair. */
export function splitSchedule(text: string | undefined): { on: string; off: string; hours: string } | null {
  const parts = text?.match(/^ON (.+?), OFF (.+)$/);
  const on = parts?.[1]!.match(CLOCK);
  const off = parts?.[2]!.match(CLOCK);
  if (!on || !off) return null;
  const long = (minutes(off) - minutes(on) + 1440) % 1440 || 1440;
  return { on: on[0], off: off[0], hours: (long / 60).toFixed(1) };
}
