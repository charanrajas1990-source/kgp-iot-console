import { useMemo, useState } from 'react';
import { getType } from '@kgp/shared';
import { rank, stateWord, type Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { StateSymbol } from './Icon.tsx';
import { FarBank, Landmark, LANDMARK_ORDER, landmarkTop, type LandmarkLife } from './Landmarks.tsx';

const SCALE = 0.86;
const place = (k: string) => { const i = LANDMARK_ORDER.indexOf(k); return i < 0 ? LANDMARK_ORDER.length : i; };

interface Kind { key: string; label: string; items: Shown[]; worst: Shown; online: number; needs: number; life: LandmarkLife }

/** What the landmark shows of the real readings. Only devices that report now count. */
function lifeOf(key: string, items: Shown[]): LandmarkLife {
  const on = items.filter((s) => s.conn === 'online');
  const nums = (m: string) => on.map((s) => s.values[m]).filter((v): v is number => typeof v === 'number');
  const metric = key === 'tank' ? 'level' : key === 'dustbin' ? 'fill' : '';
  const levels = metric ? nums(metric) : [];
  return {
    ...(levels.length ? { level: levels.reduce((a, b) => a + b, 0) / levels.length / 100 } : {}),
    lit: key === 'street_light' && nums('load').some((v) => v > 0),
    turning: key === 'rain_wind' && nums('windSpeed').some((v) => v > 0),
    ...(key === 'traffic' && on[0] ? { phase: String(on[0].values.phase ?? '') } : {}),
  };
}

/** The same for one device, on its own page. */
export const landmarkLife = (s: Shown) => lifeOf(s.device.typeKey, [s]);

/**
 * The town, live: one landmark for each kind of device this person has, standing on the ground line under
 * the header. The mark above it is the worst state of that kind right now. Pressing one filters the list.
 */
export function Skyline({ all, type, onType }: { all: Shown[] | null; type: string; onType: (k: string) => void }) {
  const [over, setOver] = useState('');
  const kinds = useMemo<Kind[]>(() => {
    const by = new Map<string, Shown[]>();
    for (const s of all ?? []) by.set(s.device.typeKey, [...(by.get(s.device.typeKey) ?? []), s]);
    return [...by].map(([key, items]) => ({
      key, items, label: getType(key)?.label ?? key, online: items.filter((s) => s.conn === 'online').length, needs: items.filter((s) => rank(s) < 3).length,
      worst: items.reduce((a, b) => (rank(b) < rank(a) ? b : a)), life: lifeOf(key, items),
    })).sort((a, b) => place(a.key) - place(b.key) || a.label.localeCompare(b.label));
  }, [all]);
  const shown = kinds.find((k) => k.key === (over || type));

  if (all && !all.length) {
    return (
      <div className="skyline is-empty">
        <FarBank />
        <div className="sky-row" aria-hidden>{LANDMARK_ORDER.map((k) => <span key={k} className="sky-item"><Landmark kind={k} scale={SCALE} /></span>)}</div>
        <p className="sky-says">{t('skyEmpty')}</p>
      </div>
    );
  }
  return (
    <div className="skyline">
      <FarBank />
      <div className="sky-row" role="group" aria-label={t('typeStrip')}>
        <button type="button" className="sky-item sky-all" aria-pressed={type === ''} onClick={() => onType('')}>{t('typeStripAll')} <b className="num">{all?.length ?? '–'}</b></button>
        {kinds.map((k) => (
          <button key={k.key} type="button" className="sky-item" aria-pressed={type === k.key} title={k.label}
            onClick={() => onType(type === k.key ? '' : k.key)} onPointerEnter={(e) => { if (e.pointerType === 'mouse') setOver(k.key); }} onPointerLeave={() => setOver('')} onFocus={() => setOver(k.key)} onBlur={() => setOver('')}>
            <span className="sr-only">{k.label}, {stateWord(k.worst)}, </span>
            <span className={`sky-mark state-${k.worst.tone}`} style={{ top: (landmarkTop(k.key) - 17) * SCALE }}><StateSymbol tone={k.worst.tone} size={12} /></span>
            <Landmark kind={k.key} scale={SCALE} life={k.life} />
            <b className="num">{k.items.length}</b>
          </button>
        ))}
      </div>
      <p className="sky-says" aria-hidden>
        {shown ? <><b>{shown.label}</b> {t('skyKind', { n: shown.items.length, online: shown.online })}{shown.needs > 0 && <> {t('skyNeeds', { n: shown.needs })}</>}</> : t('skyHint')}
      </p>
    </div>
  );
}
