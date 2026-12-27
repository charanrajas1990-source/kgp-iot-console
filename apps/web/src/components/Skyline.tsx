import type { Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { FarBank, Landmark, LANDMARK_ORDER, type LandmarkLife } from './Landmarks.tsx';

/** What a device's landmark shows of its real readings, on its own page. Only a device that reports now counts. */
export function landmarkLife(s: Shown): LandmarkLife {
  if (s.conn !== 'online') return {};
  const n = (m: string) => { const v = s.values[m]; return typeof v === 'number' ? v : undefined; };
  const key = s.device.typeKey;
  const level = key === 'tank' ? n('level') : key === 'dustbin' ? n('fill') : undefined;
  return {
    ...(level !== undefined ? { level: level / 100 } : {}), lit: key === 'street_light' && (n('load') ?? 0) > 0,
    turning: (key === 'rain_wind' || key === 'wind_turbine') && (n('windSpeed') ?? 0) > 0, ...(key === 'traffic' ? { phase: String(s.values.phase ?? '') } : {}),
  };
}

/** The town before its first device. */
export function Skyline() {
  return (
    <div className="skyline is-empty">
      <FarBank />
      <div className="sky-row" aria-hidden>{LANDMARK_ORDER.map((k) => <span key={k} className="sky-item"><Landmark kind={k} scale={0.86} /></span>)}</div>
      <p className="sky-says">{t('skyEmpty')}</p>
    </div>
  );
}
