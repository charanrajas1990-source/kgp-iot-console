import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { getType } from '@kgp/shared';
import { DeviceCard } from '../components/DeviceCard.tsx';
import type { NetworkSite } from '../components/NetworkDiagram.tsx';
import { rank, shown, stateWord, type Shown } from '../lib/device.ts';
import { useLive, useNow } from '../lib/live.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './manage/common.tsx';

/** Pins closer than this on the screen are shown as one group. */
const GROUP_PX = 46;
const MAX_ZOOM = 18;
type Pin = { lat: number; lng: number; items: Shown[] };
/** The state is a mark as well as a colour, so it does not depend on seeing colours. */
const MARK: Record<Shown['tone'], string> = { online: '', attention: '!', fault: '×', offline: '×', never: '?' };

/** Joins devices whose pins would overlap at this zoom. */
function group(map: L.Map, list: Shown[]): Pin[] {
  const pins: (Pin & { p: L.Point })[] = [];
  for (const s of list) {
    const p = map.project([s.device.lat!, s.device.lng!], map.getZoom());
    const near = pins.find((x) => x.p.distanceTo(p) < GROUP_PX);
    if (near) near.items.push(s); else pins.push({ p, lat: s.device.lat!, lng: s.device.lng!, items: [s] });
  }
  return pins;
}

export function MapPage() {
  const live = useLive();
  const now = useNow(5000);
  const [params, setParams] = useSearchParams();
  const { data, error, reload } = useLoad<{ sites: NetworkSite[] }>('/network');
  useEffect(() => { const id = setInterval(reload, 30_000); return () => clearInterval(id); }, [reload]);
  const f = { q: params.get('q') ?? '', type: params.get('type') ?? '', status: params.get('status') ?? '', network: params.get('network') ?? '', site: params.get('site') ?? '', mode: params.get('mode') ?? '', attention: params.get('attention') === '1' };
  const set = (k: string, v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); };

  const all = useMemo(() => (data?.sites ?? []).flatMap((s) => s.stops.map((d) => shown(d, live.entries.get(d.id), now))), [data, live.entries, now, live.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = f.q.trim().toLowerCase();
  const matching = all.filter((s) => (!f.type || s.device.typeKey === f.type) && (!f.status || s.conn === f.status) && (!f.network || s.device.network === f.network)
    && (!f.site || s.device.siteId === f.site) && (!f.mode || s.device.mode === f.mode) && (!f.attention || rank(s) < 3)
    && (!q || s.device.name.toLowerCase().includes(q) || s.device.siteName.toLowerCase().includes(q)));
  const placed = matching.filter((s) => s.device.lat !== undefined && s.device.lng !== undefined);
  const types = [...new Set(all.map((s) => s.device.typeKey))].sort((a, b) => (getType(a)?.label ?? a).localeCompare(getType(b)?.label ?? b));

  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [zoom, setZoom] = useState(0);
  const [picked, setPicked] = useState<string[]>([]);
  const [tilesFail, setTilesFail] = useState(false);
  const ready = data !== null;

  useEffect(() => {
    if (!ready || !box.current || mapRef.current) return;
    const map = L.map(box.current, { center: [16.54, 81.52], zoom: 11, maxZoom: MAX_ZOOM, zoomAnimation: !matchMedia('(prefers-reduced-motion: reduce)').matches });
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: MAX_ZOOM, referrerPolicy: 'origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" rel="noreferrer" target="_blank">OpenStreetMap</a>',
    }).on('tileerror', () => setTilesFail(true)).on('tileload', () => setTilesFail(false)).addTo(map);
    layer.current = L.layerGroup().addTo(map);
    map.on('zoomend', () => setZoom(map.getZoom()));
    mapRef.current = map;
    setZoom(map.getZoom());
    return () => { map.remove(); mapRef.current = null; layer.current = null; };
  }, [ready]);

  const fit = () => {
    if (mapRef.current && placed.length) mapRef.current.fitBounds(L.latLngBounds(placed.map((s) => [s.device.lat!, s.device.lng!])), { padding: [40, 40], maxZoom: 15 });
  };
  // Move the map when the filters change, not on every reading.
  const placedIds = placed.map((s) => s.device.id).sort().join();
  useEffect(fit, [placedIds, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pins are redrawn only when a position, a state, the zoom or the selection changes; focus stays on the pin.
  const drawKey = `${zoom}|${picked.join()}|${placed.map((s) => `${s.device.id}${s.tone}${s.device.lat},${s.device.lng}`).join()}`;
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !layer.current) return;
    const focused = (document.activeElement as HTMLElement | null)?.dataset['pin'];
    layer.current.clearLayers();
    for (const pin of group(map, placed)) {
      const worst = [...pin.items].sort((a, b) => rank(a) - rank(b))[0]!;
      const many = pin.items.length > 1;
      const label = many ? `${t('mapGroup', { n: pin.items.length })} ${stateWord(worst)}` : `${worst.device.name}, ${worst.device.siteName}, ${stateWord(worst)}`;
      const on = pin.items.some((s) => picked.includes(s.device.id));
      const el = document.createElement('span');
      el.textContent = many ? String(pin.items.length) : MARK[worst.tone];
      const m = L.marker([pin.lat, pin.lng], {
        icon: L.divIcon({ className: `pin pin-${worst.tone}${many ? ' pin-many' : ''}${on ? ' pin-on' : ''}`, html: el, iconSize: [44, 44] }), title: label, keyboard: true, riseOnHover: true, zIndexOffset: (4 - rank(worst)) * 1000,
      });
      const open = () => {
        const spread = L.latLngBounds(pin.items.map((s) => [s.device.lat!, s.device.lng!]));
        const samePlace = spread.getNorthEast().equals(spread.getSouthWest(), 1e-5);
        if (many && !samePlace && map.getZoom() < MAX_ZOOM) map.fitBounds(spread, { padding: [60, 60], maxZoom: Math.min(MAX_ZOOM, map.getZoom() + 4) });
        setPicked(pin.items.map((s) => s.device.id));
      };
      m.on('click', open);
      m.addTo(layer.current);
      const node = m.getElement();
      if (node) {
        const id = pin.items[0]!.device.id;
        node.dataset['pin'] = id;
        node.setAttribute('role', 'button');
        node.setAttribute('aria-label', label);
        node.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
        if (focused === id) node.focus({ preventScroll: true });
      }
    }
  }, [drawKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const cards = placed.filter((s) => picked.includes(s.device.id)).sort((a, b) => rank(a) - rank(b));
  const select = (id: string, label: string, key: string, value: string, none: string, options: [string, string][]) => (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} onChange={(e) => set(key, e.target.value)}>
        <option value="">{none}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );

  return (
    <>
      <PageHead title={t('mapTitle')} lede={t('mapLede')} />
      {error && !data ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <section className="panel">
          <div className="filters" role="search">
            <div className="field field-q"><label htmlFor="m-q">{t('search')}</label>
              <input id="m-q" className="input" type="search" value={f.q} onChange={(e) => set('q', e.target.value)} placeholder={t('searchPlaceholder')} autoComplete="off" /></div>
            {select('m-type', t('filterType'), 'type', f.type, t('allTypes'), types.map((k) => [k, getType(k)?.label ?? k]))}
            {select('m-status', t('filterStatus'), 'status', f.status, t('allStatuses'), [['online', t('stOnline')], ['offline', t('stOffline')], ['never', t('stNever')]])}
            {select('m-net', t('filterNetwork'), 'network', f.network, t('allNetworks'), [['WiFi', t('annWifi')], ['LTE', t('annLte')]])}
            {select('m-mode', t('filterMode'), 'mode', f.mode, t('allModes'), [['auto', t('modeAuto')], ['on', t('modeOn')], ['off', t('modeOff')]])}
            {select('m-site', t('filterSite'), 'site', f.site, t('allSites'), data.sites.map((s) => [s.id, s.name]))}
            <label className="check"><input type="checkbox" checked={f.attention} onChange={(e) => set('attention', e.target.checked ? '1' : '')} /> {t('filterAttention')}</label>
          </div>
          <div className="map-row">
            <div>
              <div ref={box} className="map-box" role="region" aria-label={t('mapLabel')} />
              <div className="map-foot">
                <ul className="map-key">
                  {([['online', 'mapKeyOnline'], ['attention', 'mapKeyAttention'], ['fault', 'mapKeyFault'], ['never', 'mapKeyNever']] as const).map(([tone, k]) => (
                    <li key={tone}><span className={`pin pin-${tone}`} aria-hidden="true"><span>{MARK[tone]}</span></span>{t(k)}</li>
                  ))}
                </ul>
                <button type="button" className="btn" onClick={fit} disabled={!placed.length}>{t('mapFit')}</button>
              </div>
              {tilesFail && <p className="empty-line" role="status">{t('mapTilesFail')}</p>}
              {matching.length > placed.length && <p className="empty-line">{t('mapNoPosition', { n: matching.length - placed.length })}</p>}
            </div>
            <div className="map-side" aria-live="polite">
              {matching.length === 0 ? <p className="muted">{t(all.length ? 'mapNone' : 'mapEmpty')}</p> : cards.length === 0 ? <p className="muted">{t('mapPick')}</p> : (
                <>
                  {cards.length > 1 && <p><b>{t('mapHere', { n: cards.length })}</b></p>}
                  <ul className="dcards">{cards.map((s) => <DeviceCard key={s.device.id} s={s} now={now} />)}</ul>
                </>
              )}
            </div>
          </div>
        </section>
      )}
    </>
  );
}
