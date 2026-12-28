import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { roundPlace, type Place } from '@kgp/shared';
import { t } from '../lib/strings.ts';

const HOME: L.LatLngTuple = [16.5449, 81.5212]; // Bhimavaram, when nothing else is known
const ZOOM = 17;

/** A map to put one pin on: tap the place, or drag the pin. `near` is where it opens while there is no pin.
 * Without `onPick` it only shows the pin. */
export default function PlaceMap({ place, near = null, onPick }: { place: Place | null; near?: Place | null; onPick?: (p: Place) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pin = useRef<L.Marker | null>(null);
  const pick = useRef(onPick);
  pick.current = onPick;
  const fixed = !onPick;
  const words = t(fixed ? 'plShowPin' : 'plPin');
  const [tilesFail, setTilesFail] = useState(false);

  useEffect(() => {
    const start = place ?? near;
    const map = L.map(box.current!, { center: start ? [start.lat, start.lng] : HOME, zoom: place ? ZOOM : 14, maxZoom: 19, scrollWheelZoom: false, dragging: !(fixed && matchMedia('(pointer: coarse)').matches), zoomAnimation: !matchMedia('(prefers-reduced-motion: reduce)').matches });
    map.attributionControl.setPrefix(false);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, referrerPolicy: 'origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" rel="noreferrer" target="_blank">OpenStreetMap</a>',
    }).on('tileerror', () => setTilesFail(true)).on('tileload', () => setTilesFail(false)).addTo(map);
    if (!fixed) map.on('click', (e) => { const at = e.latlng.wrap(); pick.current?.(roundPlace({ lat: at.lat, lng: at.lng })); });
    mapRef.current = map;
    return () => { map.remove(); mapRef.current = null; pin.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const lat = place?.lat, lng = place?.lng;
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (lat === undefined || lng === undefined) { pin.current?.remove(); pin.current = null; return; }
    if (pin.current) pin.current.setLatLng([lat, lng]);
    else {
      const m = L.marker([lat, lng], { draggable: !fixed, interactive: !fixed, keyboard: false, title: words, alt: words, icon: L.divIcon({ className: 'place-pin', html: '<svg viewBox="0 0 32 42" width="32" height="42" aria-hidden="true"><path d="M16 41S30 26 30 15.500A14 14 0 0 0 2 15.500C2 26 16 41 16 41z" fill="#235FD0" stroke="#fff" stroke-width="2"/><circle cx="16" cy="15.500" r="5.500" fill="#fff"/></svg>', iconSize: [44, 48], iconAnchor: [22, 47] }) });
      m.on('dragend', () => { const at = m.getLatLng().wrap(); pick.current?.(roundPlace({ lat: at.lat, lng: at.lng })); });
      m.addTo(map);
      pin.current = m;
    }
    if (!map.getBounds().pad(-0.1).contains([lat, lng])) map.setView([lat, lng], Math.max(ZOOM, map.getZoom()));
  }, [lat, lng]);
  // With no pin yet, the map follows the chosen site.
  useEffect(() => { if (lat === undefined && near) mapRef.current?.setView([near.lat, near.lng], 14); }, [near?.lat, near?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  return <><div ref={box} className={`map-box place-map${fixed ? ' place-show' : ''}`} role="region" aria-label={t(fixed ? 'plShowMap' : 'plMap')} />{tilesFail && <p className="hint" role="status">{t('mapTilesFail')}</p>}</>;
}
