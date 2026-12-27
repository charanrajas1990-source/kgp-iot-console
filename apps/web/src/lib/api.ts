import { hasPassword, newNonce, NONCE_HEADER, sealBody, sealContext, TIME_HEADER, type Me, type SealKey } from '@kgp/shared';
import { connection } from './offline.ts';
import { OFFLINE_HEADER, SAVED_AT_HEADER } from './pwa-constants.ts';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public errors: string[] = []) {
    super(message);
  }
  /** Every sentence the server gave, for showing next to a form. */
  get all(): string[] {
    return this.errors.length ? this.errors : [this.message];
  }
}

let csrfToken = '';
export const setCsrf = (t: string) => { csrfToken = t; };

let onSignedOut: (() => void) | undefined;
export const onSessionEnded = (fn: () => void) => { onSignedOut = fn; };

/** The server's key for sealing passwords, and how far this device's clock is from the server's. */
let sealKey: Promise<SealKey & { skewMs: number }> | undefined;
function getSealKey(): Promise<SealKey & { skewMs: number }> {
  sealKey ??= fetch('/api/auth/key', { credentials: 'same-origin', cache: 'no-store' })
    .then(async (r) => {
      if (!r.ok) throw new Error('no key');
      const k = await r.json() as SealKey;
      return { ...k, skewMs: Date.parse(k.time) - Date.now() };
    })
    .catch((e: unknown) => { sealKey = undefined; throw e; });
  return sealKey;
}
/**
 * Waits for a server that is starting or restarting: up to a minute, only while this device is online.
 * Used for signing in only. A command to a device must never be held back and sent later.
 */
async function awaitSealKey(): Promise<void> {
  const until = Date.now() + 60_000;
  for (;;) {
    try { await getSealKey(); return; } catch (e) {
      if (!navigator.onLine || Date.now() > until) throw e;
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
}
/** The server did not answer, or something in front of it answered for it. The password was not judged. */
export const noAnswer = (e: unknown) => e instanceof ApiError && (e.code === 'NETWORK' || e.status === 502 || e.status === 503 || e.status === 504);

/** Fetches the key ahead of time, so signing in does not wait for it. */
export const prepareSealing = () => { void getSealKey().catch(() => undefined); };

/** Every change carries a one-time number and a time stamp; passwords are encrypted inside it (scope SEC-02, SEC-03). */
async function protectedRequest(method: string, path: string, body: unknown): Promise<{ headers: Record<string, string>; body: unknown }> {
  const key = await getSealKey();
  const nonce = newNonce();
  const time = new Date(Date.now() + key.skewMs).toISOString();
  const headers = { [NONCE_HEADER]: nonce, [TIME_HEADER]: time };
  if (!hasPassword(body)) return { headers, body };
  if (!crypto.subtle) throw new ApiError(0, 'INSECURE', 'This address is not secure, so your password cannot be protected. Open the console with https.');
  return { headers, body: await sealBody(key, sealContext(method, `/api${path}`.split('?')[0]!, nonce, time), body) };
}

/** Same-origin JSON calls to our API only. The session lives in an httpOnly cookie. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, retried = false): Promise<T> {
  let res: Response;
  try {
    if (path.startsWith('/auth/login')) await awaitSealKey();
    const guarded = method === 'GET' ? { headers: {}, body } : await protectedRequest(method, path, body);
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' && csrfToken ? { 'x-csrf-token': csrfToken } : {}),
        ...guarded.headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(guarded.body) } : {}),
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    connection.failed();
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.headers.get(OFFLINE_HEADER)) connection.savedCopy(res.headers.get(SAVED_AT_HEADER) ?? undefined);
  else if (res.status < 500 || res.status === 501) connection.reached();
  else if (res.status === 502 || res.status === 503 || res.status === 504) connection.failed();
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : undefined;
  if (!res.ok) {
    // The server restarted with a new key, or this device's clock moved. Nothing was done: ask for the key and try once more.
    if (res.status === 400 && (data?.code === 'SEAL_KEY_CHANGED' || data?.code === 'REPLAY') && !retried) {
      sealKey = undefined;
      return api<T>(method, path, body, true);
    }
    if (res.status === 401 && !path.startsWith('/auth/login')) onSignedOut?.();
    throw new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? 'Something went wrong. Try again.', Array.isArray(data?.errors) ? data.errors : []);
  }
  return data as T;
}

/** Downloads a file from our API (exports, CSV) using the session cookie. */
export async function download(path: string, fallbackName: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  } catch {
    connection.failed();
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.headers.get(OFFLINE_HEADER)) connection.savedCopy(res.headers.get(SAVED_AT_HEADER) ?? undefined);
  else if (res.status < 500 || res.status === 501) connection.reached();
  else if (res.status === 502 || res.status === 503 || res.status === 504) connection.failed();
  if (!res.ok) {
    if (res.status === 401) onSignedOut?.();
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : undefined;
    throw new ApiError(res.status, data?.code ?? 'ERROR', data?.message ?? 'The download failed. Try again.');
  }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const getMe = () => api<Me>('GET', '/auth/me');
