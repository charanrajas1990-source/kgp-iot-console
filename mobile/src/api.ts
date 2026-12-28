import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';
import { hasPassword, NONCE_HEADER, sealContext, TIME_HEADER, type Me, type SealKey } from '@kgp/shared';
import { b64url, sealBody } from './seal';
import { t } from './strings';

/** The app talks only to the console's own server. The web preview uses the address it was opened from. */
export const SERVER = Platform.OS === 'web' ? '' : (process.env.EXPO_PUBLIC_SERVER_URL ?? 'https://kgp-iot-console.vercel.app').replace(/\/+$/, '');
/** Sending passwords without https is refused, except to a computer on the desk during development. */
const secure = Platform.OS === 'web' || SERVER.startsWith('https://') || __DEV__;

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public errors: string[] = []) { super(message); }
  get all(): string[] { return this.errors.length ? this.errors : [this.message]; }
}

let csrfToken: string | undefined;
let onSignedOut: (() => void) | undefined;
export const setCsrf = (v: string | undefined) => { csrfToken = v; };
export const whenSignedOut = (f: () => void) => { onSignedOut = f; };

const random = (n: number) => Crypto.getRandomValues(new Uint8Array(n));
let sealKey: Promise<SealKey & { skewMs: number }> | undefined;
function getSealKey() {
  sealKey ??= send('/auth/key', { method: 'GET' }).then(async (r) => {
    if (!r.ok) throw new ApiError(r.status, 'NO_KEY', t('noServer'));
    const k = await r.json() as SealKey;
    return { ...k, skewMs: Date.parse(k.time) - Date.now() };
  }).catch((e: unknown) => { sealKey = undefined; throw e; });
  return sealKey;
}

async function send(path: string, init: { method: string; headers?: Record<string, string>; body?: string }): Promise<Response> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 60_000);
  try {
    // The session is an httpOnly cookie kept by the phone's own cookie store; this code never sees it.
    return await fetch(`${SERVER}/api${path}`, {
      ...init, credentials: 'include', cache: 'no-store', signal: stop.signal,
      headers: { accept: 'application/json', ...(Platform.OS === 'web' ? {} : { 'user-agent': `KGP-Console-App/1.0 (${Platform.OS === 'ios' ? 'iPhone' : 'Android'})` }), ...init.headers },
    });
  } catch {
    throw new ApiError(0, 'NETWORK', t('noServer'));
  } finally { clearTimeout(timer); }
}

export async function api<T>(method: 'GET' | 'POST', path: string, body?: unknown, retried = false): Promise<T> {
  if (!secure) throw new ApiError(0, 'INSECURE', t('notSecure'));
  let headers: Record<string, string> = {};
  let payload = body;
  if (method !== 'GET') {
    const key = await getSealKey();
    const nonce = b64url(random(18));
    const time = new Date(Date.now() + key.skewMs).toISOString();
    headers = { [NONCE_HEADER]: nonce, [TIME_HEADER]: time, ...(csrfToken ? { 'x-csrf-token': csrfToken } : {}) };
    if (hasPassword(body)) payload = sealBody(random, key, sealContext(method, `/api${path}`.split('?')[0]!, nonce, time), body);
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await send(path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(payload) } : {}) });
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() as { code?: string; message?: string; errors?: string[] } : undefined;
  if (!res.ok) {
    // The server restarted with a new key, or this phone's clock moved. Nothing was done: ask for the key and try once more.
    if (res.status === 400 && (data?.code === 'SEAL_KEY_CHANGED' || data?.code === 'REPLAY') && !retried) {
      sealKey = undefined;
      return api<T>(method, path, body, true);
    }
    if (res.status === 401 && !path.startsWith('/auth/login')) onSignedOut?.();
    throw new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? t('failed'), Array.isArray(data?.errors) ? data.errors : []);
  }
  return data as T;
}
/** A picture that needs the session, as an address an Image can show. Undefined when there is none or it cannot be loaded. */
export async function picture(path: string): Promise<string | undefined> {
  try {
    const res = await send(path, { method: 'GET', headers: { accept: 'image/jpeg' } });
    if (!res.ok) return undefined;
    const blob = await res.blob();
    return await new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = () => ok(undefined); r.readAsDataURL(blob); });
  } catch { return undefined; }
}
export const getMe = () => api<Me>('GET', '/auth/me');
export const messageOf = (e: unknown) => (e instanceof ApiError ? e.all : [t('failed')]);
