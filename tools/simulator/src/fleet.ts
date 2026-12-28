/**
 * DEVELOPMENT ONLY: the simulated devices themselves, without any transport. Used by the MQTT
 * simulator (index.ts) and by the hosted demo (apps/api/src/demo), which feeds readings straight in.
 */
import { getType, type DeviceTypeDef } from '@kgp/shared';
import { SAMPLE_DEVICES, SAMPLE_RAW, SIM_ENERGY_EPOCH, hash01, simulatedEnergy, simulatedInfo } from '@kgp/shared/sample-fleet';

export type Mode = 'normal' | 'offline' | 'bad' | 'alert' | 'ignore-commands';

const COUNTERS = new Set(['energy', 'runHours', 'odometer', 'totalFlow', 'totalVolume', 'generated', 'sessionEnergy', 'waterUsedToday', 'totalRainfall', 'entries', 'exits', 'revenue', 'motionEvents']);

export interface SimDevice {
  /** Set after a simulated over-the-air update. */
  firmware?: string;
  slug: string;
  name: string;
  type: DeviceTypeDef;
  network: 'WiFi' | 'LTE';
  values: Record<string, number | string>;
  outputOn: boolean;
  mode: Mode;
  badStep: number;
}

export function createFleet(): SimDevice[] {
  return SAMPLE_RAW.map((raw, i) => ({
    slug: SAMPLE_DEVICES[i]!.slug, name: raw.name, type: getType(raw.type)!, network: raw.network, values: { ...raw.values },
    outputOn: raw.outputOn, mode: raw.startsOffline ? 'offline' : 'normal', badStep: 0,
  }));
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** Moves each reading a little, keeps counters rising, and respects whether the output is on. */
export function step(d: SimDevice, rand = Math.random, now = Date.now()): void {
  const v = d.values;
  for (const m of d.type.metrics) {
    const cur = v[m.key];
    if (m.kind !== 'number' || typeof cur !== 'number' || m.key === 'capacity') continue; // a tank does not grow
    // Meters follow a fixed curve over time (shared with the history backfill), so they never go back.
    const metered = simulatedEnergy(d.slug, m.key, now);
    if (metered !== undefined) { v[m.key] = metered; continue; }
    if (COUNTERS.has(m.key)) {
      if (d.outputOn || !d.type.controllable) v[m.key] = round(cur + rand() * Math.max(0.01, Math.abs(cur) * 0.0005), Math.max(m.decimals, 2));
      continue;
    }
    const [lo, hi] = m.scale ?? [Math.min(0, cur * 0.5), Math.max(1, cur * 1.5)];
    const span = hi - lo || 1;
    v[m.key] = round(clamp(cur + (rand() * 2 - 1) * span * 0.02, lo, hi), m.decimals);
  }
  switch (d.type.key) {
    case 'traffic': v.phase = ['Red', 'Yellow', 'Green'][Math.floor(rand() * 3)]!; break;
    case 'parking': {
      const total = Number(v.total) || 120;
      const occ = clamp(Math.round(Number(v.occupied) + (rand() * 6 - 3)), 0, total);
      v.occupied = occ; v.available = total - occ; v.occupancy = round((occ / total) * 100, 1); break;
    }
    case 'gas_leak': v.status = Number(v.gasLevel) > 400 ? 'Leak Detected' : 'Safe'; break;
    case 'smoke_detector': v.status = Number(v.smokeLevel) > 40 ? 'Smoke Detected' : 'Clear'; break;
    case 'fire_alarm_gateway': v.status = Number(v.activeAlarms) > 0 ? 'Alarm' : 'Normal'; v.activeAlarms = 0; break;
    case 'rain_wind': if (rand() < 0.1) v.windDirection = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.floor(rand() * 8)]!; break;
    case 'irrigation_valve': v.valveStatus = d.outputOn ? 'Open' : 'Closed'; if (!d.outputOn) v.flowRate = 0; break;
    case 'gps_tracker': if (!d.outputOn) { v.speed = 0; v.ignition = 'OFF'; } else v.ignition = 'ON'; break;
    case 'generator_monitor': v.status = d.outputOn && Number(v.load) > 0 ? 'Running' : 'Standby'; break;
    case 'tank': v.volume = Math.round(Number(v.level) * 50); break;
  }
  if (d.type.controllable && !d.outputOn && ['street_light', 'smart_meter', 'motor', 'ev_charger', 'water_flow_meter', 'irrigation_controller'].includes(d.type.key)) {
    if ('load' in v) v.load = 0;
    if ('current' in v) v.current = 0;
    if ('rpm' in v) v.rpm = 0;
    if ('power' in v) v.power = 0;
    if ('flowRate' in v) v.flowRate = 0;
  }
}

/** Pushes the type's watched reading beyond its limit. */
export function applyAlert(d: SimDevice): void {
  const lim = d.type.limit;
  if (!lim) return;
  if (lim.high !== undefined) d.values[lim.metric] = round(lim.high * 1.25 + 1, 1);
  else if (lim.low !== undefined) d.values[lim.metric] = round(lim.low * 0.5, 1);
}

/** A sequence of broken messages, for testing validation and the rejected-messages log. */
export function badPayload(d: SimDevice): string {
  const variants = [
    'not json at all',
    JSON.stringify({ device: d.name }),
    JSON.stringify({ device: d.name, values: { [d.type.primary]: 'not-a-number' } }),
    JSON.stringify({ device: d.name, values: { surpriseField: 42, [d.type.primary]: d.values[d.type.primary] } }),
    JSON.stringify([1, 2, 3]),
  ];
  return variants[d.badStep++ % variants.length]!;
}

/** The vehicle tracker drives a slow round of about 1 km, so that a moving position can be seen. */
function gpsOf(d: SimDevice, now: number) {
  const home = SAMPLE_DEVICES.find((x) => x.slug === d.slug);
  if (d.type.key !== 'gps_tracker' || home?.lat === undefined || home.lng === undefined) return {};
  const a = (now / 600_000) * 2 * Math.PI, r5 = (n: number) => Math.round(n * 1e5) / 1e5;
  return { gps: { lat: r5(home.lat + 0.0015 * Math.sin(a)), lng: r5(home.lng + 0.0015 * Math.cos(a)) } };
}

export function payloadFor(d: SimDevice, withTs: boolean): string {
  if (d.mode === 'bad') return badPayload(d);
  if (d.mode === 'alert') applyAlert(d);
  return JSON.stringify({ device: d.name, values: d.values, info: simulatedInfo(d.slug, d.network, Date.now(), d.firmware), ...gpsOf(d, Date.now()), ...(withTs ? { ts: Math.floor(Date.now() / 1000) } : {}) });
}

/** The sample values a device started with (to undo an alert scenario). */
export const startValues = (d: SimDevice) => ({ ...SAMPLE_RAW.find((r) => r.name === d.name)!.values });

/** Repeatable random numbers from a text seed (mulberry32), so every demo server computes the same reading. */
export function seededRand(seed: string): () => number {
  let a = Math.floor(hash01(seed) * 4294967296) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The values a simulated device sends in the time slot starting at `slotMs`, worked out from the time
 * alone so that every server running the hosted demo sends exactly the same message: readings wander a
 * little around the sample values, counters rise by about 0.5 % a day, meters follow the shared curve.
 */
export function slotValues(d: SimDevice, slotMs: number, outputOn: boolean): Record<string, number | string> {
  const sim: SimDevice = { ...d, values: startValues(d), outputOn };
  step(sim, seededRand(`${d.slug}|${slotMs}`), slotMs);
  const days = Math.max(0, (slotMs - SIM_ENERGY_EPOCH) / 86400_000);
  for (const m of d.type.metrics) {
    const base = sim.values[m.key];
    if (m.kind !== 'number' || typeof base !== 'number' || !COUNTERS.has(m.key)) continue;
    if (simulatedEnergy(d.slug, m.key, slotMs) !== undefined) continue;
    const start = Number(startValues(d)[m.key]) || 0;
    sim.values[m.key] = round(start * (1 + 0.005 * days) + (base - start), Math.max(m.decimals, 2));
  }
  return sim.values;
}
