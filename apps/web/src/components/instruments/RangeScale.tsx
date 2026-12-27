import { formatNumber } from '@kgp/shared';
import type { Shown } from '../../lib/device.ts';

/** A ruler for the main reading of a card: the normal range is marked on it, and a pointer shows the value. */
export function RangeScale({ s, metricKey }: { s: Shown; metricKey: string }) {
  const m = s.type?.metrics.find((x) => x.key === metricKey);
  const v = s.values[metricKey];
  const lim = s.type?.limit?.metric === metricKey ? s.type.limit : undefined;
  if (!m || typeof v !== 'number') return null;
  const [lo, hi] = m.scale ?? (m.unit === '%' ? [0, 100] : lim ? [Math.min(0, v, lim.low ?? 0), Math.max(v, lim.high ?? 0, (lim.low ?? 0) * 2) * 1.25 || 1] : [0, 0]);
  if (hi <= lo) return null;
  const at = (x: number) => Math.min(100, Math.max(0, ((x - lo) / (hi - lo)) * 100));
  const from = at(lim?.low ?? lo), to = at(lim?.high ?? hi);
  return (
    <div className={`rscale state-${s.tone}`} aria-hidden>
      <div className="rscale-track">
        {lim && <span className="rscale-ok" style={{ left: `${from}%`, width: `${to - from}%` }} />}
        <span className="rscale-fill" style={{ width: `${at(v)}%` }} />
        <span className="rscale-mark" style={{ left: `${at(v)}%` }} />
      </div>
      <div className="rscale-ends num"><span>{formatNumber(lo, 0)}</span><span>{formatNumber(hi, 0)}</span></div>
    </div>
  );
}
