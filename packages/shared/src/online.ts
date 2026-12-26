export const OFFLINE_MULTIPLIER = 3;
export const DEFAULT_INTERVAL_SEC = 15;

export type Connectivity = 'online' | 'offline' | 'never';

/** A device is online if heard from within 3 times its expected interval. */
export function connectivity(lastSeenAt: string | undefined | null, intervalSec: number, now: Date): Connectivity {
  if (!lastSeenAt) return 'never';
  const seen = Date.parse(lastSeenAt);
  if (Number.isNaN(seen)) return 'never';
  const interval = intervalSec > 0 ? intervalSec : DEFAULT_INTERVAL_SEC;
  return now.getTime() - seen <= OFFLINE_MULTIPLIER * interval * 1000 ? 'online' : 'offline';
}
