/**
 * The only code that knows the device message format.
 *
 * Default format (OPEN_QUESTIONS.md #1, not yet confirmed by the client):
 *   topic: devices/{slug}/telemetry
 *   body:  {"device":"BOREWELL-MOTOR-01","values":{"rpm":1440,"vibration":1.2}, "ts"?: ..., "msgId"?: ..., "gps"?: {"lat":16.5449,"lng":81.5212}}
 *
 * The device is identified by the topic only. The "device" name in the body is recorded for
 * debugging but never used to pick a device, because any device could send any name.
 */
import type { DeviceTypeDef } from './device-types.ts';
import { GPS_FIELDS, readGps, type Place } from './place.ts';

export const MAX_MESSAGE_BYTES = 8 * 1024;
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TELEMETRY_TOPIC = /^devices\/([^/]+)\/telemetry$/;
const STATUS_TOPIC = /^devices\/([^/]+)\/status$/;
const MAX_TEXT_LENGTH = 64;

export type RawValue = number | string;

export type ParseResult =
  | {
      ok: true;
      slug: string;
      values: Record<string, unknown>;
      deviceTime?: string;
      deviceName?: string;
      messageId?: string;
      info?: { firmware?: string; simOperator?: string; signal?: number };
      /** Where the device says it is, from its own GPS. */
      gps?: Place;
    }
  | { ok: false; slug?: string; reason: string };

export function slugFromTelemetryTopic(topic: string): string | null {
  const m = TELEMETRY_TOPIC.exec(topic);
  return m ? m[1]! : null;
}

export function slugFromStatusTopic(topic: string): string | null {
  const m = STATUS_TOPIC.exec(topic);
  return m ? m[1]! : null;
}

export function telemetryTopic(slug: string): string {
  return `devices/${slug}/telemetry`;
}

/** Legacy command topic used by the client's current firmware. */
export function legacyCommandTopic(slug: string): string {
  return `devices/${slug}/telemetry/command`;
}

export function slugFromName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64);
}

/** Accepts epoch seconds, epoch milliseconds or an ISO string. Rejects times far from now. */
export function parseDeviceTime(ts: unknown, now: Date): string | undefined {
  let ms: number | undefined;
  if (typeof ts === 'number' && Number.isFinite(ts)) ms = ts < 1e12 ? ts * 1000 : ts;
  else if (typeof ts === 'string' && ts.length <= 40) {
    const p = Date.parse(ts);
    if (!Number.isNaN(p)) ms = p;
  }
  if (ms === undefined) return undefined;
  // A device clock more than a year off is treated as "no clock" rather than trusted.
  if (Math.abs(ms - now.getTime()) > 365 * 24 * 3600 * 1000) return undefined;
  return new Date(ms).toISOString();
}

export function parseTelemetry(topic: string, payload: Uint8Array | string, now: Date): ParseResult {
  const slug = slugFromTelemetryTopic(topic);
  if (!slug) return { ok: false, reason: 'Topic is not devices/{id}/telemetry' };
  if (!SLUG_PATTERN.test(slug)) return { ok: false, slug, reason: 'Device id in topic has characters that are not allowed' };

  const size = typeof payload === 'string' ? new TextEncoder().encode(payload).byteLength : payload.byteLength;
  if (size > MAX_MESSAGE_BYTES) return { ok: false, slug, reason: `Message larger than ${MAX_MESSAGE_BYTES} bytes` };

  const text = typeof payload === 'string' ? payload : new TextDecoder('utf-8', { fatal: false }).decode(payload);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, slug, reason: 'Message is not valid JSON' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, slug, reason: 'Message is not a JSON object' };
  const b = body as Record<string, unknown>;
  const values = b.values;
  if (!values || typeof values !== 'object' || Array.isArray(values)) return { ok: false, slug, reason: 'Message has no "values" object' };

  // A position is not a reading: it may stand in "gps", beside the values, or among them.
  const gps = readGps(b.gps) ?? readGps(b) ?? readGps(values);
  const readings = Object.fromEntries(Object.entries(values).filter(([k]) => !GPS_FIELDS.includes(k)));
  const result: ParseResult = { ok: true, slug, values: readings, ...(gps ? { gps } : {}) };
  if (typeof b.device === 'string') result.deviceName = b.device.slice(0, 100);
  const deviceTime = parseDeviceTime(b.ts ?? b.time ?? b.timestamp, now);
  if (deviceTime) result.deviceTime = deviceTime;
  const info = parseInfo(b.info);
  if (info) result.info = info;
  const id = b.msgId ?? b.seq;
  if ((typeof id === 'string' && id.length <= 64) || (typeof id === 'number' && Number.isFinite(id))) result.messageId = String(id);
  return result;
}

const INFO_TEXT = /^[\w .+()/-]{1,40}$/;

/** Optional "info": {"fw": "1.4.2", "sim": "Jio", "rssi": -71}. Anything else is ignored. */
export function parseInfo(raw: unknown): { firmware?: string; simOperator?: string; signal?: number } | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: { firmware?: string; simOperator?: string; signal?: number } = {};
  const fw = r.fw ?? r.firmware;
  if (typeof fw === 'string' && INFO_TEXT.test(fw)) out.firmware = fw;
  const sim = r.sim ?? r.simOperator;
  if (typeof sim === 'string' && INFO_TEXT.test(sim)) out.simOperator = sim;
  const sig = r.rssi ?? r.signal;
  if (typeof sig === 'number' && Number.isFinite(sig) && sig >= -150 && sig <= 0) out.signal = Math.round(sig);
  return Object.keys(out).length ? out : undefined;
}

export interface ValidatedValues {
  accepted: Record<string, RawValue>;
  unknown: Record<string, unknown>;
  rejected: { key: string; reason: string }[];
}

/** Checks each value against the device type. Never throws, never drops silently. */
export function validateValues(type: DeviceTypeDef, values: Record<string, unknown>): ValidatedValues {
  const out: ValidatedValues = { accepted: {}, unknown: {}, rejected: [] };
  for (const [key, value] of Object.entries(values)) {
    const metric = type.metrics.find((m) => m.key === key);
    if (!metric) {
      out.unknown[key] = value;
      continue;
    }
    if (metric.kind === 'number') {
      if (typeof value === 'number' && Number.isFinite(value)) out.accepted[key] = value;
      else out.rejected.push({ key, reason: `Expected a number, got ${describe(value)}` });
    } else {
      if (typeof value === 'string') {
        if (value.length > MAX_TEXT_LENGTH) out.rejected.push({ key, reason: `Text longer than ${MAX_TEXT_LENGTH} characters` });
        else out.accepted[key] = value;
      } else if (typeof value === 'number' && Number.isFinite(value)) out.accepted[key] = String(value);
      else if (typeof value === 'boolean') out.accepted[key] = value ? 'ON' : 'OFF';
      else out.rejected.push({ key, reason: `Expected text, got ${describe(value)}` });
    }
  }
  return out;
}

function describe(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'a list';
  if (typeof v === 'number') return Number.isFinite(v) ? 'a number' : 'an invalid number';
  return typeof v === 'string' ? 'text' : typeof v;
}
