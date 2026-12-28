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
