import { createHash, randomBytes } from 'node:crypto';
import { getType, parseTelemetry, validateValues } from '@kgp/shared';
import type { LivePush } from '../live/push.ts';
import type { Device } from '../store/devices.ts';
import type { MessageLogEntry } from '../store/ephemeral.ts';
import type { Stores } from '../store/index.ts';

export interface IngestDeps {
  stores: Stores;
  live: LivePush;
  clock: () => Date;
  health?: IngestHealth;
  /** Runs after a reading became the device's latest (alert checks). Errors are logged, not thrown. */
  onReading?: (device: Device, values: Record<string, number | string>, receivedAt: string) => Promise<void>;
}

export interface IngestInput {
  topic: string;
  payload: Uint8Array | string;
  /** When the broker / IoT Core received it. Defaults to now. */
  receivedAt?: Date;
}

export type IngestOutcome =
  | { result: 'accepted' | 'partial' | 'older'; deviceId: string }
  | { result: 'duplicate'; deviceId: string }
  | { result: 'discovered'; slug: string }
  | { result: 'rejected'; reason: string };

/** Counters for the System health page; kept in memory per process. */
export class IngestHealth {
  lastMessageAt?: string;
  lastAcceptedAt?: string;
  accepted = 0;
  rejected = 0;
  duplicates = 0;
  discovered = 0;
}

/** Short-lived cache of slug → device so every message does not re-read the registry. */
class DeviceCache {
  private map = new Map<string, { device: Device | null; until: number }>();
  constructor(private ttlMs = 30_000) {}
  get(slug: string, now: number) {
    const hit = this.map.get(slug);
    return hit && hit.until > now ? hit : undefined;
  }
  set(slug: string, device: Device | null, now: number) {
    this.map.set(slug, { device, until: now + (device ? this.ttlMs : 5_000) });
  }
  clear() {
    this.map.clear();
  }
}

export const deviceCache = new DeviceCache();

const rid = () => randomBytes(6).toString('base64url');
const DEDUP_WINDOW_MS = 5_000;

export async function ingestTelemetry(deps: IngestDeps, input: IngestInput): Promise<IngestOutcome> {
  const { stores } = deps;
  const now = deps.clock();
  const receivedAt = (input.receivedAt ?? now).toISOString();
  const bodyText = typeof input.payload === 'string' ? input.payload : Buffer.from(input.payload).toString('utf8');
  const health = deps.health;
  if (health) health.lastMessageAt = receivedAt;

  const log = (e: Omit<MessageLogEntry, 'at' | 'topic' | 'body'>) =>
    stores.ephemeral.logMessage({ at: receivedAt, topic: input.topic, body: bodyText, ...e }, rid());

  const parsed = parseTelemetry(input.topic, input.payload, now);
  if (!parsed.ok) {
    if (health) health.rejected++;
    await log({ result: 'rejected', reason: parsed.reason });
    return { result: 'rejected', reason: parsed.reason };
  }

  // Identify the device by its topic only.
  let cached = deviceCache.get(parsed.slug, now.getTime());
  if (!cached) {
    const id = await stores.devices.idForSlug(parsed.slug);
    const device = id ? await stores.devices.getMeta(id) : null;
    deviceCache.set(parsed.slug, device, now.getTime());
    cached = deviceCache.get(parsed.slug, now.getTime())!;
  }
  const device = cached.device;
  if (!device || device.archivedAt) {
    if (health) health.discovered++;
    await stores.discovered.record(parsed.slug, receivedAt, bodyText);
    await log({ result: 'discovered', reason: device ? 'Device is archived' : 'No registered device uses this topic' });
    return { result: 'discovered', slug: parsed.slug };
  }

  const type = getType(device.typeKey);
  if (!type) {
    await log({ result: 'rejected', reason: `Unknown device type "${device.typeKey}"`, deviceId: device.id });
    return { result: 'rejected', reason: 'Unknown device type' };
  }

  const checked = validateValues(type, parsed.values);
  const unknownFields = Object.keys(checked.unknown);
  const acceptedKeys = Object.keys(checked.accepted);
  if (acceptedKeys.length === 0) {
    if (health) health.rejected++;
    const reason = checked.rejected.length ? 'No valid readings in message' : 'Message has no readings for this device type';
    await log({ result: 'rejected', reason, deviceId: device.id, unknownFields, rejectedFields: checked.rejected });
    return { result: 'rejected', reason };
  }

  // Duplicates: exact by device time or message id when sent; otherwise identical body within 5 s
  // (MQTT redelivery). Repeated identical readings minutes apart are real and kept.
  const dedupKey = parsed.deviceTime
    ? `t:${parsed.deviceTime}`
    : parsed.messageId
      ? `m:${parsed.messageId}`
      : `h:${createHash('sha1').update(bodyText).digest('base64url')}:${Math.floor(Date.parse(receivedAt) / DEDUP_WINDOW_MS)}`;
  if (!(await stores.telemetry.markIfNew(device.id, dedupKey, now))) {
    if (health) health.duplicates++;
    await log({ result: 'duplicate', deviceId: device.id });
    return { result: 'duplicate', deviceId: device.id };
  }

  const at = parsed.deviceTime ?? receivedAt;
  await stores.telemetry.put({ deviceId: device.id, at, receivedAt, ...(parsed.deviceTime ? { deviceTime: parsed.deviceTime } : {}), values: checked.accepted }, rid());
  const newest = await stores.devices.applyReading(device.id, at, receivedAt, checked.accepted, parsed.info, parsed.gps);

  const result = !newest ? 'older' : checked.rejected.length || unknownFields.length ? 'partial' : 'accepted';
  await log({
    result, deviceId: device.id,
    ...(unknownFields.length ? { unknownFields } : {}),
    ...(checked.rejected.length ? { rejectedFields: checked.rejected } : {}),
    ...(result === 'older' ? { reason: 'Older than the reading already shown; kept in history only' } : {}),
  });

  if (health) {
    health.accepted++;
    health.lastAcceptedAt = receivedAt;
  }
  // Older readings still prove the device is alive, so the pulse is sent; values only if newest.
  deps.live.reading({ deviceId: device.id, siteId: device.siteId, at, receivedAt, values: newest ? checked.accepted : {} });
  if (deps.onReading) {
    // An older reading still proves the device is alive (ends an offline alert) but is not judged.
    await deps.onReading(device, newest ? checked.accepted : {}, receivedAt).catch(() => undefined);
  }
  return { result, deviceId: device.id };
}
