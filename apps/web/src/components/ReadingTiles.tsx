import { formatNumber, readingPicture, readingRange } from '@kgp/shared';
import { formatValue, rangeText, type Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { StateTag } from './StateTag.tsx';

/** One tile for each reading of the device: picture, value, name, and where it lies in its usual range (scope 1.5). */
export function ReadingTiles({ s }: { s: Shown }) {
  const type = s.type!;
  return (
    <ul className="rtiles">
      {type.metrics.map((m) => {
        const raw = s.values[m.key];
        const v = formatValue(type, m.key, raw);
        const normal = rangeText(type, m.key);
        const breach = s.breach?.metric === m.key;
        const range = typeof raw === 'number' ? readingRange(m) : undefined;
        const at = range && typeof raw === 'number' ? Math.min(100, Math.max(0, ((raw - range[0]) / (range[1] - range[0])) * 100)) : 0;
        return (
          <li key={m.key} className={breach ? `is-out state-${s.tone}` : ''}>
            <span className="pic" aria-hidden style={{ width: 36, height: 36, fontSize: 19 }}>{readingPicture(type.key, m.key)}</span>
            <span className="rtile-name">{m.label}</span>
            <span className="rtile-value num"><b key={s.arrivedAt ?? 0} className={s.arrivedAt && Date.now() - s.arrivedAt < 1500 ? 'value-flash' : ''}>{v.text}</b>{v.unit && <span className="unit">{v.unit}</span>}</span>
            {breach && <StateTag s={s} />}
            {range && <span className="rtile-bar" aria-hidden><i style={{ width: `${at}%` }} /></span>}
            {range && <span className="rtile-ends num" aria-hidden><span>{t('rangeMin', { v: formatNumber(range[0], 0) })}</span><span>{t('rangeMax', { v: formatNumber(range[1], 0) })}</span></span>}
            {normal && <span className="rtile-normal">{t('normalRange', { range: normal })}</span>}
          </li>
        );
      })}
    </ul>
  );
}
