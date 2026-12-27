import { useMemo, useState } from 'react';
import { getType, typePicture } from '@kgp/shared';
import { rank, type Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { Icon, StateSymbol } from './Icon.tsx';

/** Every kind of device this person has, with its count; pressing one filters the list (scope 3.1, type strip). */
export function TypeChips({ all, type, onType }: { all: Shown[]; type: string; onType: (k: string) => void }) {
  const kinds = useMemo(() => {
    const by = new Map<string, { n: number; needs: number }>();
    for (const s of all) { const k = by.get(s.device.typeKey) ?? { n: 0, needs: 0 }; k.n++; if (rank(s) < 3) k.needs++; by.set(s.device.typeKey, k); }
    return [...by].map(([key, v]) => ({ key, ...v, label: getType(key)?.label ?? key })).sort((a, b) => a.label.localeCompare(b.label));
  }, [all]);
  const [open, setOpen] = useState(false);
  const many = kinds.length > 14;
  return (
    <section className="chips-panel" aria-labelledby="chips-t">
      <h2 id="chips-t">{t('typeStrip')}</h2><p className="muted">{t('typeStripHint')}</p>
      <div className={`type-chips${many && !open ? ' is-short' : ''}`} role="group" aria-label={t('typeStrip')}>
        <button type="button" className="tchip" aria-pressed={type === ''} onClick={() => onType('')}>{t('typeStripAll')} <b className="num">{all.length}</b></button>
        {[...kinds].sort((a, b) => Number(b.key === type) - Number(a.key === type)).map((k) => (
          <button key={k.key} type="button" className="tchip" aria-pressed={type === k.key} onClick={() => onType(type === k.key ? '' : k.key)}>
            {/* The name first, so it is what a screen reader says first. */}
            <span className="tchip-name">{k.label}</span> <b className="num">{k.n}</b>
            {k.needs > 0 && <span className="tchip-needs state-attention"><StateSymbol tone="attention" size={12} /><span className="sr-only">{t('skyNeeds', { n: k.needs })}</span></span>}
            <span className="tchip-pic" aria-hidden>{typePicture(k.key)}</span>
          </button>
        ))}
      </div>
      {many && <button type="button" className="btn btn-quiet chips-more" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="chevron" /> {open ? t('typeStripLess') : t('typeStripMore', { n: kinds.length })}</button>}
    </section>
  );
}
