import { useMemo } from 'react';
import type { FleetDevice, SiteDto } from '@kgp/shared';
import { shown, type Shown } from './device.ts';
import { useLive, useNow } from './live.ts';
import { useLoad } from './useLoad.ts';

/** One location with its devices, as `/network` answers. */
export interface NetworkSite extends SiteDto { stops: FleetDevice[] }

/** Every device this person sees, kept current by the live updates. Null until the first answer. */
export function useAllDevices(): Shown[] | null {
  const live = useLive();
  const now = useNow(5000);
  const { data } = useLoad<{ sites: NetworkSite[] }>('/network');
  return useMemo(() => data && data.sites.flatMap((s) => s.stops.map((d) => shown(d, live.entries.get(d.id), now))), [data, live.entries, now, live.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
}
