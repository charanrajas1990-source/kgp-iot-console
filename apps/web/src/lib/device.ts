import { connectivity, formatNumber, getMetric, getType, limitBreach, type Connectivity, type DeviceTypeDef, type FleetDevice } from '@kgp/shared';
import { t } from './strings.ts';
import type { LiveEntry } from './live.ts';

export type Tone = 'online' | 'attention' | 'fault' | 'offline' | 'never';

export interface Shown {
  device: FleetDevice;
  type: DeviceTypeDef | undefined;
  values: Record<string, number | string>;
  lastSeenAt: string | undefined;
  conn: Connectivity;
  breach: { metric: string; direction: 'low' | 'high' } | null;
  /** An open alert the readings do not show: a failed command or update, or a rule. */
  alert?: FleetDevice['alert'];
  tone: Tone;
  arrivedAt?: number;
}

/**
 * The type as this device uses it: the limit is the one the server says is in force (reference
 * default, or as an Admin changed it), or none if reading alerts are off for it.
 */
export function withLimit(base: DeviceTypeDef | undefined, limit: FleetDevice['limit']): DeviceTypeDef | undefined {
  if (!base) return undefined;
  const { limit: _ref, ...rest } = base;
  return limit ? { ...rest, limit } : rest;
}

/** Merges the last server snapshot with live WebSocket values and recomputes state for "now". */
export function shown(d: FleetDevice, entry: LiveEntry | undefined, now: Date): Shown {
  const type = withLimit(getType(d.typeKey), d.limit);
  const values = entry ? { ...d.values, ...entry.values } : d.values;
  const lastSeenAt = entry && (!d.lastSeenAt || entry.lastSeenAt > d.lastSeenAt) ? entry.lastSeenAt : d.lastSeenAt;
  const conn = connectivity(lastSeenAt, d.expectedIntervalSec, now);
  const dir = type?.limit && conn === 'online' ? limitBreach(type.limit, values[type.limit.metric]) : null;
  const breach = dir && type?.limit ? { metric: type.limit.metric, direction: dir } : null;
  let tone: Tone = conn === 'online' ? 'online' : conn;
  if (conn === 'offline') tone = 'fault';
  if (d.alert && conn !== 'offline') tone = 'attention';
  if (breach) tone = type?.lifeSafety ? 'fault' : 'attention';
  return { device: d, type, values, lastSeenAt, conn, breach, tone, ...(d.alert ? { alert: d.alert } : {}), ...(entry ? { arrivedAt: entry.arrivedAt } : {}) };
}

export function rank(s: Shown): number {
  if (s.breach) return s.tone === 'fault' ? 0 : 1;
  if (s.alert && s.conn !== 'offline') return 1;
  if (s.conn === 'offline') return 2;
  if (s.conn === 'never') return 3;
  return 4;
}

export function stateWord(s: Pick<Shown, 'conn' | 'breach' | 'alert'>): string {
  if (s.breach) return s.breach.direction === 'low' ? t('stLow') : t('stHigh');
  if (s.conn === 'offline') return t('stOffline');
  if (s.alert) return t(s.alert.kind === 'update' ? 'stUpdateFailed' : s.alert.kind === 'command' ? 'stCommandFailed' : 'stRuleAlert');
  if (s.conn === 'never') return t('stNever');
  return t('stOnline');
}

export function formatValue(type: DeviceTypeDef | undefined, key: string, value: number | string | undefined): { text: string; unit: string } {
  if (value === undefined || value === null || value === '') return { text: t('noValue'), unit: '' };
  const m = type ? getMetric(type, key) : undefined;
  if (typeof value === 'number') return { text: formatNumber(value, m?.decimals ?? 0), unit: m?.unit ?? '' };
  return { text: String(value), unit: '' };
}

export function rangeText(type: DeviceTypeDef, key: string): string | null {
  const lim = type.limit;
  if (!lim || lim.metric !== key) return null;
  const m = getMetric(type, key);
  const u = m?.unit ? ` ${m.unit}` : '';
  const d = m?.decimals ?? 0;
  if (lim.low !== undefined && lim.high !== undefined) return `${formatNumber(lim.low, d)}–${formatNumber(lim.high, d)}${u}`;
  if (lim.low !== undefined) return `${formatNumber(lim.low, d)}${u} or more`;
  if (lim.high !== undefined) return lim.high === 0 ? 'none' : `up to ${formatNumber(lim.high, d)}${u}`;
  return null;
}

/** Current mode of a device that can be controlled (DEV-14). */
export const modeWord = (m?: string) => (m === 'on' ? t('modeOn') : m === 'off' ? t('modeOff') : t('modeAuto'));
