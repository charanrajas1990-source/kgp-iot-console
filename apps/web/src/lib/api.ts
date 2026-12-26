import type { Me } from '@kgp/shared';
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

/** Same-origin JSON calls to our API only. The session lives in an httpOnly cookie. */
export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      credentials: 'same-origin',
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(method !== 'GET' && csrfToken ? { 'x-csrf-token': csrfToken } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    connection.failed();
    throw new ApiError(0, 'NETWORK', 'Could not reach the server. Check your connection and try again.');
  }
  if (res.headers.get(OFFLINE_HEADER)) connection.savedCopy(res.headers.get(SAVED_AT_HEADER) ?? undefined);
  else if (res.status < 500 || res.status === 501) connection.reached();
  else if (res.status === 502 || res.status === 503 || res.status === 504) connection.failed();
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : undefined;
  if (!res.ok) {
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
