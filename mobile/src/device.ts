import { formatNumber, getMetric, getType, type FleetDevice } from '@kgp/shared';
import { t } from './strings';
export type Tone = 'online' | 'attention' | 'fault' | 'never';
/** The server decides what is online and what is outside its limit; the app only shows it. */
export function toneOf(d: FleetDevice): Tone {
  if (d.connectivity === 'offline') return 'fault';
  if (d.connectivity === 'never') return 'never';
  if (d.outOfRange.length) return getType(d.typeKey)?.lifeSafety ? 'fault' : 'attention';
  if (d.alert) return 'attention'; // a failed command or update, or a rule
  return 'online';
}
export function wordOf(d: FleetDevice): string {
  if (d.connectivity === 'offline') return t('offline');
  if (d.connectivity === 'never') return t('never');
  const b = d.outOfRange[0];
  return b ? t(b.direction) : d.alert ? t('attention') : t('online');
}
export const MARK: Record<Tone, string> = { online: '', attention: '!', fault: '×', never: '?' };
export const rankOf = (d: FleetDevice) => ({ fault: d.connectivity === 'online' ? 0 : 2, attention: 1, never: 3, online: 4 })[toneOf(d)];
export function valueText(d: Pick<FleetDevice, 'typeKey'>, key: string, v: number | string | null | undefined): string {
  if (v === undefined || v === null || v === '') return t('noValue');
  const type = getType(d.typeKey);
  const m = type ? getMetric(type, key) : undefined;
  return typeof v === 'number' ? `${formatNumber(v, m?.decimals ?? 0)}${m?.unit ? ` ${m.unit}` : ''}` : String(v);
}
export function rangeOf(d: FleetDevice, key: string): string | null {
  const l = d.limit;
  if (!l || l.metric !== key) return null;
  if (l.low !== undefined && l.high !== undefined) return `${valueText(d, key, l.low)} – ${valueText(d, key, l.high)}`;
  if (l.low !== undefined) return t('orMore', { v: valueText(d, key, l.low) });
  if (l.high !== undefined) return l.high === 0 ? t('none') : t('upTo', { v: valueText(d, key, l.high) });
  return null;
}
export const modeWord = (m: 'auto' | 'on' | 'off') => t(m === 'auto' ? 'modeAuto' : m === 'on' ? 'modeOn' : 'modeOff');
