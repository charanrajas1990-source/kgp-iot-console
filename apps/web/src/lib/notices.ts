import { useEffect, useState } from 'react';
import type { NoticesDto } from '@kgp/shared';
import { api } from './api.ts';

const listeners = new Set<() => void>();
/** Call after something that changes what the bell shows. */
export const noticesChanged = () => listeners.forEach((f) => f());

/** What the bell shows: loaded now, when `key` changes, every minute, and when the page is looked at again. */
export function useNotices(on: boolean, key: string): NoticesDto | null {
  const [data, setData] = useState<NoticesDto | null>(null);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    const load = () => { if (document.visibilityState === 'visible') api<NoticesDto>('GET', '/notices').then((d) => { if (alive) setData(d); }).catch(() => undefined); };
    load();
    const id = setInterval(load, 60_000);
    listeners.add(load);
    document.addEventListener('visibilitychange', load);
    return () => { alive = false; clearInterval(id); listeners.delete(load); document.removeEventListener('visibilitychange', load); };
  }, [on, key]);
  return data;
}
