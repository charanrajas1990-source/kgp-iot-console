import { newestFirmware, withUpdateFlag } from './newest-firmware.ts';
import {
  istDate, can, connectivity, deviceAllowed, devicePlan, expectedIntervalAt, getType, limitBreach, seesEverything, siteAllowed,
  type Connectivity, type DeviceInfo, type FleetDevice, type FleetResponse, type Principal, type SiteDto,
} from '@kgp/shared';
import type { AlertRuleShape } from '@kgp/shared';
import type { DeviceWithState, Site } from '../store/devices.ts';
import { effectiveRule, problemText, ruleCache } from './alerts.ts';
import type { Stores } from '../store/index.ts';
import type { Alert } from '../store/alerts.ts';
import type { UpdateDevice } from '../store/updates.ts';
import type { Schedule } from '../store/automation.ts';
import { scheduleFor, scheduleTextFor } from './automation.ts';

export interface FleetFilters {
  siteId?: string;
  typeKey?: string;
  status?: Connectivity;
  network?: 'WiFi' | 'LTE';
  attention?: boolean;
  mode?: 'auto' | 'on' | 'off';
  q?: string;
  page: number;
  pageSize: number;
}

function infoOf(d: DeviceWithState, newest?: Map<string, string>, stage?: DeviceInfo['updateStage'], progress?: number): Pick<FleetDevice, 'info'> {
  const info = withUpdateFlag(d.state.info, newest?.get(d.device.typeKey), stage, progress);
  return info ? { info } : {};
}

/** Where the device is: its own GPS first, then the place an Admin chose, then its location. */
function placeOf(d: DeviceWithState, site?: Site): Pick<FleetDevice, 'lat' | 'lng' | 'place' | 'gpsAt' | 'chosen'> {
  const chosen = d.device.lat !== undefined && d.device.lng !== undefined ? { lat: d.device.lat, lng: d.device.lng } : undefined;
  const gps = d.state.gps;
  if (gps) return { lat: gps.lat, lng: gps.lng, place: 'gps', gpsAt: gps.at, ...(chosen ? { chosen } : {}) };
  if (chosen) return { ...chosen, place: 'chosen' };
  return site?.lat !== undefined && site.lng !== undefined ? { lat: site.lat, lng: site.lng, place: 'site' } : {};
}

/** Offline, an open alert, or a failed update (scope 3.1, "Needs attention"). */
export const needsAttention = (d: FleetDevice) => d.outOfRange.length > 0 || d.connectivity === 'offline' || Boolean(d.alert);

export function toFleetDevice(d: DeviceWithState, siteName: string, now: Date, rule?: AlertRuleShape, site?: Site, schedules?: Schedule[], newest?: Map<string, string>, now_?: { alert?: FleetDevice['alert'] | undefined; stage?: DeviceInfo['updateStage'] | undefined; progress?: number | undefined }): FleetDevice {
  const type = getType(d.device.typeKey);
  const every = expectedIntervalAt(d.device, now);
  const conn = connectivity(d.state.lastSeenAt, every, now);
  const schedule = schedules?.length ? scheduleFor(schedules, d.device, istDate(now)) : undefined;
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
    expectedIntervalSec: every, connectivity: conn, plan: devicePlan(d.device),
    ...(schedule ? { scheduleText: scheduleTextFor(schedule, d.device, site, now) } : {}),
    ...(d.state.liveViewUntil && Date.parse(d.state.liveViewUntil) > now.getTime() ? { liveViewUntil: d.state.liveViewUntil } : {}),
    ...(d.state.lastSeenAt ? { lastSeenAt: d.state.lastSeenAt } : {}),
    values: d.state.values, outOfRange, ...(limit ? { limit: { ...limit } } : {}), simulated: d.device.simulated,
    ...(type?.controllable ? { mode: d.state.mode ?? 'auto', ...(d.state.modeAt ? { modeAt: d.state.modeAt } : {}) } : {}),
    ...infoOf(d, newest, now_?.stage, now_?.progress), ...(now_?.alert ? { alert: now_.alert } : {}),
    ...placeOf(d, site), ...(d.device.photoAt ? { photoAt: d.device.photoAt } : {}),
    createdAt: d.device.createdAt,
  };
}

/** Problems first: out of range, then offline, then never heard from, then healthy. */
export function problemRank(d: FleetDevice): number {
  if (d.outOfRange.length || (d.alert && d.connectivity !== 'offline')) return 0;
  if (d.connectivity === 'offline') return 1;
  if (d.connectivity === 'never') return 2;
  return 3;
}

const bySiteOrder = (a: Site, b: Site) => a.order - b.order || a.name.localeCompare(b.name);

/** True when location access alone decides what this user sees (no single devices, no vendor company). */
export const bySiteOnly = (p: Principal) => seesEverything(p) || (p.role !== 'Vendor' && !p.vendor && !(p.deviceIds?.length));

/** Every device the user reaches, with its location. Archived devices are left out. */
export async function visibleDevicesWithSites(stores: Stores, p: Principal): Promise<{ sites: Site[]; devices: { device: DeviceWithState; site: Site }[] }> {
  const all = (await stores.sites.list()).sort(bySiteOrder);
  const scan = bySiteOnly(p) ? all.filter((s) => siteAllowed(p, s.id) || seesEverything(p)) : all;
  const lists = await Promise.all(scan.map((s) => stores.devices.listBySite(s.id)));
  const devices = lists.flatMap((list, i) => list.filter((d) => !d.device.archivedAt && deviceAllowed(p, d.device)).map((d) => ({ device: d, site: scan[i]! })));
  const withDevices = new Set(devices.map((d) => d.site.id));
  const sites = scan.filter((s) => siteAllowed(p, s.id) || seesEverything(p) || withDevices.has(s.id));
  return { sites, devices };
}

/** Locations the user may see: assigned ones, plus those holding a device they reach. */
export async function allowedSites(stores: Stores, p: Principal): Promise<Site[]> {
  if (bySiteOnly(p)) return (await stores.sites.list()).filter((s) => can(p, 'view', s.id)).sort(bySiteOrder);
  return (await visibleDevicesWithSites(stores, p)).sites;
}

/** What goes on with a device now that its readings do not show. Limit and offline alerts follow from the readings. */
function presentOf(active: Alert[], updating: UpdateDevice[]) {
  const alerts = new Map<string, FleetDevice['alert']>();
  for (const a of active) if ((a.kind === 'command' || a.kind === 'update' || a.kind === 'rule') && !alerts.has(a.deviceId)) alerts.set(a.deviceId, { id: a.id, kind: a.kind, text: problemText(a) });
  const stages = new Map(updating.map((u) => [u.deviceId, u]));
  return (id: string) => ({ alert: alerts.get(id), stage: stages.get(id)?.stage as DeviceInfo['updateStage'], progress: stages.get(id)?.progress });
}
/** The same for one device's page. */
export const presentFor = async (stores: Stores, id: string) => presentOf(...await Promise.all([stores.alerts.active(), stores.updates.open()]))(id);

/** Every device the user may see. */
export async function loadVisibleDevices(stores: Stores, p: Principal, now: Date): Promise<{ sites: Site[]; devices: FleetDevice[] }> {
  const [{ sites, devices }, rules, schedules, newest, active, updating] = await Promise.all([
    visibleDevicesWithSites(stores, p), ruleCache.get(stores, now.getTime()), stores.schedules.list(), newestFirmware(stores), stores.alerts.active(), stores.updates.open(),
  ]);
  const present = presentOf(active, updating);
  return { sites, devices: devices.map((d) => toFleetDevice(d.device, d.site.name, now, effectiveRule(rules, d.device.device), d.site, schedules, newest, present(d.device.device.id))) };
}

/** Ids of every device the user reaches, or '*' for all; used to filter live messages. */
export async function visibleDeviceIds(stores: Stores, p: Principal): Promise<Set<string> | '*'> {
  if (seesEverything(p)) return '*';
  return new Set((await visibleDevicesWithSites(stores, p)).devices.map((d) => d.device.device.id));
}

export async function listFleet(stores: Stores, p: Principal, f: FleetFilters, now: Date): Promise<FleetResponse> {
  const { sites, devices } = await loadVisibleDevices(stores, p, now);
  const counts = {
    online: devices.filter((d) => d.connectivity === 'online').length,
    offline: devices.filter((d) => d.connectivity === 'offline').length,
    never: devices.filter((d) => d.connectivity === 'never').length,
    attention: devices.filter(needsAttention).length,
    wifi: devices.filter((d) => d.network === 'WiFi').length,
    lte: devices.filter((d) => d.network === 'LTE').length,
  };
  const q = f.q?.trim().toLowerCase();
  const filtered = devices
    .filter((d) => (f.siteId ? d.siteId === f.siteId : true))
    .filter((d) => (f.typeKey ? d.typeKey === f.typeKey : true))
    .filter((d) => (f.status ? d.connectivity === f.status : true))
    .filter((d) => (f.network ? d.network === f.network : true))
    .filter((d) => (f.mode ? d.mode === f.mode : true))
    .filter((d) => (f.attention ? needsAttention(d) : true))
    .filter((d) => (q ? d.name.toLowerCase().includes(q) || d.siteName.toLowerCase().includes(q) || d.slug.includes(q) || (getType(d.typeKey)?.label.toLowerCase().includes(q) ?? false) : true))
    .sort((a, b) => problemRank(a) - problemRank(b) || a.name.localeCompare(b.name));
  const start = (f.page - 1) * f.pageSize;
  const siteDtos: SiteDto[] = sites.map((s) => ({ id: s.id, name: s.name, order: s.order, ...(s.lat !== undefined ? { lat: s.lat, lng: s.lng } : {}) }));
  return { devices: filtered.slice(start, start + f.pageSize), total: filtered.length, counts, sites: siteDtos, page: f.page, pageSize: f.pageSize, generatedAt: now.toISOString() };
}

/** For live connections: the device list when location access alone does not decide, else undefined. */
export async function liveDeviceIds(stores: Stores, p: Principal): Promise<string[] | undefined> {
  if (bySiteOnly(p)) return undefined;
  const ids = await visibleDeviceIds(stores, p);
  return ids === '*' ? undefined : [...ids];
}
