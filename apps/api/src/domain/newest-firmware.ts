import { compareVersions, type DeviceInfo } from '@kgp/shared';
import type { Stores } from '../store/index.ts';
import type { Firmware } from '../store/updates.ts';

export function latestVersions(list: Firmware[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const f of list) if (!m.has(f.typeKey) || compareVersions(f.version, m.get(f.typeKey)!) > 0) m.set(f.typeKey, f.version);
  return m;
}

/** Newest version per type, kept for 15 seconds: every fleet list asks for it. */
let changes = 0;
let kept: { stores: unknown; until: number; map: Map<string, string> } | undefined;
export const forgetNewest = () => { changes++; kept = undefined; };
export async function newestFirmware(stores: Stores): Promise<Map<string, string>> {
  if (kept && kept.stores === stores && kept.until >= Date.now()) return kept.map;
  const before = changes;
  const map = latestVersions(await stores.updates.listFirmware());
  // A list read while a version was being added or deleted may be the old one: use it once, do not keep it.
  if (before === changes) kept = { stores, until: Date.now() + 15_000, map };
  return map;
}
/** Adds `updateTo` when the library has a newer version than the device reports (OTA-10). */
export function withUpdateFlag(info: DeviceInfo | undefined, latest: string | undefined, stage?: DeviceInfo['updateStage'], progress?: number): DeviceInfo | undefined {
  if (!info && !latest && !stage) return undefined;
  return {
    ...info, ...(latest ? { latest } : {}), ...(stage ? { updateStage: stage, ...(progress !== undefined ? { updateProgress: progress } : {}) } : {}),
    ...(info?.firmware && latest && compareVersions(latest, info.firmware) > 0 ? { updateTo: latest } : {}),
  };
}

