import { useSyncExternalStore } from 'react';
import { setDisplayZone, type OrgDto } from '@kgp/shared';

/** The organisation's name, logo and time zone (Settings). The last known ones show until the server answers. */
const KEY = 'kgp-org';
const listeners = new Set<() => void>();
let org: OrgDto = { name: 'KGP Inovation', timeZone: 'Asia/Kolkata' };
try {
  const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as OrgDto | null;
  if (saved?.name && saved.timeZone) org = saved;
} catch { /* storage is off: use the default */ }
try { setDisplayZone(org.timeZone); } catch { /* a zone this browser does not know */ }

export function setOrg(next: OrgDto | undefined): void {
  if (!next || JSON.stringify(next) === JSON.stringify(org)) return;
  org = next;
  try { setDisplayZone(org.timeZone); } catch { /* a zone this browser does not know: keep the last one */ }
  try { localStorage.setItem(KEY, JSON.stringify(org)); } catch { /* storage is off */ }
  listeners.forEach((f) => f());
}
export const getOrg = () => org;
export const useOrg = () => useSyncExternalStore((f) => { listeners.add(f); return () => { listeners.delete(f); }; }, getOrg);
