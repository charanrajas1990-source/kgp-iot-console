/**
 * Passwords are encrypted inside the request (scope SEC-02), so they cannot be read in the browser's
 * Network tab or in anything that records requests. ECIES with standard parts only: an ephemeral
 * P-256 key agreement with the server's public key, HKDF-SHA256, AES-256-GCM. The method, address,
 * one-time number and time stamp of the request are bound in, so a sealed password opens only in the
 * one request it was made for (SEC-03).
 */
export const SEAL_PREFIX = 'sealed:v1:';
export const SEAL_INFO = 'kgp-console sealed password v1';
export const NONCE_HEADER = 'x-kgp-nonce';
export const TIME_HEADER = 'x-kgp-time';
/** Only these fields are ever sealed or opened. */
export const SEALED_FIELDS = ['password', 'currentPassword', 'newPassword'] as const;

export interface SealKey { kid: string; publicKey: string; time: string }

export const sealContext = (method: string, path: string, nonce: string, time: string) => `${method.toUpperCase()} ${path}\n${nonce}\n${time}`;

function b64url(b: ArrayBuffer | Uint8Array): string {
  let s = '';
  for (const x of b instanceof Uint8Array ? b : new Uint8Array(b)) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromB64url(s: string): Uint8Array<ArrayBuffer> {
  const raw = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
export const newNonce = () => b64url(crypto.getRandomValues(new Uint8Array(18)));

export async function sealText(key: Pick<SealKey, 'kid' | 'publicKey'>, context: string, text: string): Promise<string> {
  const enc = new TextEncoder();
  const server = await crypto.subtle.importKey('raw', fromB64url(key.publicKey), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const own = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
  const epk = new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey));
  const shared = await crypto.subtle.importKey('raw', await crypto.subtle.deriveBits({ name: 'ECDH', public: server }, own.privateKey, 256), 'HKDF', false, ['deriveKey']);
  const aes = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: epk, info: enc.encode(SEAL_INFO) }, shared, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(context) }, aes, enc.encode(text));
  return `${SEAL_PREFIX}${[key.kid, b64url(epk), b64url(iv), b64url(ct)].join(':')}`;
}

/** A copy of `body` with every password field sealed, at any depth. */
export async function sealBody(key: Pick<SealKey, 'kid' | 'publicKey'>, context: string, body: unknown): Promise<unknown> {
  if (Array.isArray(body) || !body || typeof body !== 'object') return body;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    out[k] = typeof v === 'string' && v && (SEALED_FIELDS as readonly string[]).includes(k) ? await sealText(key, context, v) : await sealBody(key, context, v);
  }
  return out;
}

/** Whether a body holds a password, so it must be sealed before it is sent. */
export function hasPassword(body: unknown): boolean {
  if (Array.isArray(body) || !body || typeof body !== 'object') return false;
  return Object.entries(body).some(([k, v]) => (typeof v === 'string' ? Boolean(v) && (SEALED_FIELDS as readonly string[]).includes(k) : hasPassword(v)));
}
