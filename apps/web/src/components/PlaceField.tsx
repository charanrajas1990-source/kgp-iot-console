import { lazy, Suspense, useState } from 'react';
import { readPlace, roundPlace, type Place } from '@kgp/shared';
import { t } from '../lib/strings.ts';
import { Icon } from './Icon.tsx';

const PlaceMap = lazy(() => import('./PlaceMap.tsx'));

/** The exact place of a device: tap the map, use this phone's own position, paste it from Google Maps, or type the numbers. */
export function PlaceField({ lat, lng, near, note, onChange }: { note?: string | undefined; lat: string; lng: string; near: Place | null; onChange: (lat: string, lng: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ bad: boolean; text: string } | null>(null);
  const [pasted, setPasted] = useState('');
  const place = lat.trim() && lng.trim() ? readPlace(`${lat.trim()}, ${lng.trim()}`) : null;
  const put = (p: Place, text = '') => { onChange(String(p.lat), String(p.lng)); setSaid(text ? { bad: false, text } : null); };

  const here = () => {
    if (!navigator.geolocation) { setSaid({ bad: true, text: t('plNoGps') }); return; }
    setBusy(true); setSaid(null);
    navigator.geolocation.getCurrentPosition(
      (g) => {
        setBusy(false);
        const m = Math.round(g.coords.accuracy);
        put(roundPlace({ lat: g.coords.latitude, lng: g.coords.longitude }), t(m > 50 ? 'plRough' : 'plHereOk', { m }));
      },
      (e) => { setBusy(false); setSaid({ bad: true, text: t(e.code === e.PERMISSION_DENIED ? 'plDenied' : 'plNoGps') }); },
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 0 },
    );
  };
  const paste = (text: string) => {
    setPasted(text);
    if (!text.trim()) { setSaid(null); return; }
    const p = readPlace(text);
    if (p) { put(p, t('plPasteOk')); setPasted(''); } else setSaid({ bad: true, text: t(/goo\.gl/i.test(text) ? 'plShort' : 'plPasteBad') });
  };

  return (
    <fieldset className="choice-list span-2 place">
      <legend>{t('plTitle')}</legend>
      <span className="hint" id="d-pos-h">{t('fPositionHint')}</span>
      {note && <div className="info-box">{note}</div>}
      <div className="toolbar">
        <button type="button" className="btn" onClick={here} disabled={busy}><Icon name="pin" /> {busy ? t('plFinding') : t('plHere')}</button>
        {(lat || lng) && <button type="button" className="btn btn-quiet" onClick={() => { onChange('', ''); setSaid(null); }}>{t('plClear')}</button>}
      </div>
      <div role="status" aria-live="polite">{said && <div className={said.bad ? 'warn-box' : 'info-box'}>{said.text}</div>}</div>
      <Suspense fallback={<div className="map-box place-map" aria-busy="true" />}><PlaceMap place={place} near={near} onPick={(p) => put(p)} /></Suspense>
      <div className="form-grid">
        <div className="field span-2"><label htmlFor="d-paste">{t('plPaste')}</label>
          <input id="d-paste" className="input" value={pasted} onChange={(e) => paste(e.target.value)} placeholder="16.5449, 81.5212" aria-describedby="d-paste-h" autoComplete="off" />
          <span className="hint" id="d-paste-h">{t('plPasteHint')}</span></div>
        <div className="field"><label htmlFor="d-lat">{t('fLat')}</label><input id="d-lat" className="input num" inputMode="decimal" value={lat} onChange={(e) => onChange(e.target.value, lng)} aria-describedby="d-pos-h" autoComplete="off" /></div>
        <div className="field"><label htmlFor="d-lng">{t('fLng')}</label><input id="d-lng" className="input num" inputMode="decimal" value={lng} onChange={(e) => onChange(lat, e.target.value)} aria-describedby="d-pos-h" autoComplete="off" /></div>
      </div>
    </fieldset>
  );
}
