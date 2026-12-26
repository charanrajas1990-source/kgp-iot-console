import {
  can, connectivity, getType, limitBreach,
  type Connectivity, type FleetDevice, type FleetResponse, type Principal, type SiteDto,
} from '@kgp/shared';
import type { AlertRuleShape } from '@kgp/shared';
import type { DeviceWithState, Site } from '../store/devices.ts';
import { effectiveRule, ruleCache } from './alerts.ts';
import type { Stores } from '../store/index.ts';

export interface FleetFilters {
  siteId?: string;
  typeKey?: string;
  status?: Connectivity;
  network?: 'WiFi' | 'LTE';
  attention?: boolean;
  q?: string;
  page: number;
  pageSize: number;
}

export function toFleetDevice(d: DeviceWithState, siteName: string, now: Date, rule?: AlertRuleShape): FleetDevice {
  const type = getType(d.device.typeKey);
  const conn = connectivity(d.state.lastSeenAt, d.device.expectedIntervalSec, now);
  const outOfRange: FleetDevice['outOfRange'] = [];
  const limit = rule ? (rule.enabled ? rule.limit : undefined) : type?.limit;
  // Only judge readings while the device is reporting; an old value is not a current fault.
  if (limit && conn === 'online') {
    const dir = limitBreach(limit, d.state.values[limit.metric]);
    if (dir) outOfRange.push({ metric: limit.metric, direction: dir });
  }
  return {
    id: d.device.id, slug: d.device.slug, name: d.device.name, typeKey: d.device.typeKey,
    siteId: d.device.siteId, siteName, network: d.device.network,
    ...(d.device.vendor ? { vendor: d.device.vendor } : {}),
    expectedIntervalSec: d.device.expectedIntervalSec, connectivity: conn,
    ...(d.state.lastSeenAt ? { lastSeenAt: d.state.lastSeenAt } : {}),
    values: d.state.values, outOfRange, ...(limit ? { limit: { ...limit } } : {}), simulated: d.device.simulated,
  };
}

/** Problems first: out of range, then offline, then never heard from, then healthy. */
export function problemRank(d: FleetDevice): number {
  if (d.outOfRange.length) return 0;
  if (d.connectivity === 'offline') return 1;
  if (d.connectivity === 'never') return 2;
  return 3;
}

export async function allowedSites(stores: Stores, p: Principal): Promise<Site[]> {
  const sites = await stores.sites.list();
  return sites.filter((s) => can(p, 'view', s.id)).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

/** Every device the user may see, one index query per allowed site. */
export async function loadVisibleDevices(stores: Stores, p: Principal, now: Date): Promise<{ sites: Site[]; devices: FleetDevice[] }> {
  const sites = await allowedSites(stores, p);
  const [lists, rules] = await Promise.all([Promise.all(sites.map((s) => stores.devices.listBySite(s.id))), ruleCache.get(stores, now.getTime())]);
  const devices = lists.flatMap((list, i) =>
    list.filter((d) => !d.device.archivedAt).map((d) => toFleetDevice(d, sites[i]!.name, now, effectiveRule(rules, d.device))),
  );
  return { sites, devices };
}

export async function listFleet(stores: Stores, p: Principal, f: FleetFilters, now: Date): Promise<FleetResponse> {
  const { sites, devices } = await loadVisibleDevices(stores, p, now);
  const counts = {
    online: devices.filter((d) => d.connectivity === 'online').length,
    offline: devices.filter((d) => d.connectivity === 'offline').length,
    never: devices.filter((d) => d.connectivity === 'never').length,
    attention: devices.filter((d) => d.outOfRange.length > 0).length,
    wifi: devices.filter((d) => d.network === 'WiFi').length,
    lte: devices.filter((d) => d.network === 'LTE').length,
  };
  const q = f.q?.trim().toLowerCase();
  const filtered = devices
    .filter((d) => (f.siteId ? d.siteId === f.siteId : true))
    .filter((d) => (f.typeKey ? d.typeKey === f.typeKey : true))
    .filter((d) => (f.status ? d.connectivity === f.status : true))
    .filter((d) => (f.network ? d.network === f.network : true))
    .filter((d) => (f.attention ? d.outOfRange.length > 0 || d.connectivity !== 'online' : true))
    .filter((d) => (q ? d.name.toLowerCase().includes(q) || d.siteName.toLowerCase().includes(q) || d.slug.includes(q) || (getType(d.typeKey)?.label.toLowerCase().includes(q) ?? false) : true))
    .sort((a, b) => problemRank(a) - problemRank(b) || a.name.localeCompare(b.name));
  const start = (f.page - 1) * f.pageSize;
  const siteDtos: SiteDto[] = sites.map((s) => ({ id: s.id, name: s.name, order: s.order }));
  return { devices: filtered.slice(start, start + f.pageSize), total: filtered.length, counts, sites: siteDtos, page: f.page, pageSize: f.pageSize, generatedAt: now.toISOString() };
}
