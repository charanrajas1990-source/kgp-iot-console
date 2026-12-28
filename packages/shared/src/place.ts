/** A point on the map, in degrees. Six decimals are about 10 cm. */
export interface Place { lat: number; lng: number }
export const roundPlace = (p: Place): Place => ({ lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 });

const N = String.raw`(-?\d{1,3}(?:\.\d+)?)`;
/** In this order: the place's own pin in a Google Maps link comes before the middle of the screen (`@`). */
const FORMS = [
  new RegExp(`!3d${N}!4d${N}`),
  new RegExp(`[?&](?:q|query|ll|destination|daddr|mlat)=(?:loc:)?${N}(?:,\\s*|&mlon=)${N}`),
  new RegExp(`@${N},${N}`),
  new RegExp(`^geo:${N},${N}`),
  new RegExp(`^\\(?${N}[\\s,;]+${N}\\)?$`),
];

/** Reads a position copied from a map: "16.5449, 81.5212", "16.5449° N, 81.5212° E", or a link that has it inside. */
export function readPlace(text: string): Place | null {
  let s = text.trim().slice(0, 4000);
  try { s = decodeURIComponent(s.replace(/\+/g, ' ')); } catch { /* not encoded */ }
  const sides = /^([\d.]+)\s*°?\s*([NS])[\s,;]+([\d.]+)\s*°?\s*([EW])$/i.exec(s);
  if (sides) s = `${/s/i.test(sides[2]!) ? '-' : ''}${sides[1]}, ${/w/i.test(sides[4]!) ? '-' : ''}${sides[3]}`;
  for (const f of FORMS) {
    const m = f.exec(s);
    if (!m) continue;
    const p = { lat: Number(m[1]), lng: Number(m[2]) };
    return Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? roundPlace(p) : null;
  }
  return null;
}

const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'string' && /^-?\d{1,3}(\.\d+)?$/.test(v.trim()) ? Number(v) : NaN);

/** The position a device sends itself. 0, 0 means that its GPS has not found the position yet. */
export function readGps(raw: unknown): Place | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const lat = num(r.lat ?? r.latitude), lng = num(r.lng ?? r.lon ?? r.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (Math.abs(lat) < 0.01 && Math.abs(lng) < 0.01)) return undefined;
  return roundPlace({ lat, lng });
}
export const GPS_FIELDS = ['lat', 'latitude', 'lng', 'lon', 'longitude'];

/** Straight-line distance in metres. */
export function metresBetween(a: Place, b: Place): number {
  const r = Math.PI / 180, h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}
export const distanceText = (m: number) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
export const mapsLink = (p: Place) => `https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}`;
