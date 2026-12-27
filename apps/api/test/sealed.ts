import { newNonce, NONCE_HEADER, sealBody, sealContext, TIME_HEADER, type SealKey } from '@kgp/shared';
import type { App } from '../src/http/app.ts';

/** Headers and body as the web app sends them: a one-time number, a time stamp, sealed passwords. */
export async function guarded(app: App, method: string, url: string, payload: unknown, headers: Record<string, string>) {
  if (method === 'GET') return { headers };
  const key = (await app.inject({ method: 'GET', url: '/api/auth/key' })).json() as SealKey;
  const nonce = newNonce();
  const body = await sealBody(key, sealContext(method, url.split('?')[0]!, nonce, key.time), payload);
  return { headers: { ...headers, [NONCE_HEADER]: nonce, [TIME_HEADER]: key.time }, ...(body !== undefined ? { payload: body as object } : {}) };
}
