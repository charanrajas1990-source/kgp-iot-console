/** Firmware library and over-the-air updates (scope 2). */
import type { Confirmation } from './api-types.ts';

/** A .bin of up to 3 MB. An ESP32 with 4 MB of flash and two app partitions holds at most about 1.9 MB. */
export const FIRMWARE_MAX_BYTES = 3 * 1024 * 1024;
export const UPDATE_WAIT = { min: 5, max: 60, start: 15 };

export interface FirmwareDto {
  id: string;
  typeKey: string;
  typeLabel: string;
  version: string;
  notes: string;
  fileName: string;
  size: number;
  sha256: string;
  chip: string;
  uploadedByName: string;
  uploadedAt: string;
  latest: boolean;
  /** Pushed to a device at least once: it can then never be deleted (OTA-13). */
  pushed: boolean;
}
export interface FirmwareUpload { typeKey: string; version: string; notes: string; fileName: string; /** The file, base64. */ data: string }

/** `held`: waits for the person to release the rest after the test batch. `queued`: its turn comes by itself. */
export type UpdateStage = 'held' | 'queued' | 'starting' | 'downloading' | 'installing' | 'updated' | 'failed' | 'cancelled';
export const OPEN_STAGES: UpdateStage[] = ['queued', 'starting', 'downloading', 'installing'];

export interface UpdateTarget { deviceIds?: string[]; siteId?: string }
export interface UpdateInput {
  firmwareId: string;
  /** Chosen devices, or every device that fits (of one location when `siteId` is given). */
  target: UpdateTarget;
  /** Devices that go first; the rest wait until someone releases them. */
  testDeviceIds?: string[];
  waitMin: number;
}
export interface UpdateRequest extends UpdateInput { confirm: Confirmation }

export interface UpdateCandidate { id: string; name: string; siteId: string; siteName: string; version?: string; online: boolean; busy: boolean }

export interface UpdateDeviceDto {
  deviceId: string;
  deviceName: string;
  siteName: string;
  fromVersion?: string;
  stage: UpdateStage;
  /** Percent of the download. */
  progress?: number;
  detail?: string;
  test: boolean;
  tries: number;
  startedAt?: string;
  deadline?: string;
  endedAt?: string;
}
export interface UpdateJobDto {
  id: string;
  firmwareId: string;
  typeKey: string;
  typeLabel: string;
  version: string;
  reason: string;
  createdAt: string;
  createdByName: string;
  waitMin: number;
  counts: Record<UpdateStage, number>;
  total: number;
  /** Filled in when one job is opened. */
  devices?: UpdateDeviceDto[];
}

/** -1, 0 or 1. Versions are three numbers: 1.10.0 is newer than 1.9.9. */
export function compareVersions(a: string, b: string): number {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return Math.sign(d); }
  return 0;
}
export const VERSION_TEXT = /^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$/;
