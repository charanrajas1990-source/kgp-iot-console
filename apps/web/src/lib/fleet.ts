import { useEffect, useMemo, useRef } from 'react';
import type { FleetDevice, SiteDto } from '@kgp/shared';
import { shown, type Shown } from './device.ts';
import { useLive, useNow } from './live.ts';
import { useLoad } from './useLoad.ts';

/** One location with its devices, as `/network` answers. */
export interface NetworkSite extends SiteDto { stops: FleetDevice[] }

/** Every device this person sees, kept current by the live updates. Null until the first answer. */
/** `version`: anything that makes the list old when it changes, such as the firmware library. */
export function useAllDevices(followUpdates = false, version = ''): Shown[] | null {
  const live = useLive();
  const now = useNow(5000);
  const { data, reload } = useLoad<{ sites: NetworkSite[] }>('/network');
  const updating = followUpdates && Boolean(data?.sites.some((s) => s.stops.some((d) => d.info?.updateStage)));
  useEffect(() => {
    if (!updating) return;
    const h = setInterval(reload, 3000);
    return () => clearInterval(h);
  }, [updating, reload]);
  const loadedFor = useRef(version);
  useEffect(() => { if (loadedFor.current !== version) { loadedFor.current = version; reload(); } }, [version, reload]);
  return useMemo(() => data && data.sites.flatMap((s) => s.stops.map((d) => shown(d, live.entries.get(d.id), now))), [data, live.entries, now, live.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
}
