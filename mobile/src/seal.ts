/**
 * Password sealing for the app (scope SEC-02, SEC-03). Phones' JavaScript has no WebCrypto, so this does the
 * same steps as packages/shared/src/seal.ts with audited plain-JavaScript parts. mobile/test/seal.test.ts
 * proves that the server opens what this makes.
 */
import { p256 } from '@noble/curves/nist.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { gcm } from '@noble/ciphers/aes.js';
import { fromB64url, SEAL_INFO, SEAL_PREFIX, SEALED_FIELDS, type SealKey } from '../../packages/shared/src/seal.ts';

export type RandomBytes = (n: number) => Uint8Array;
const utf8 = (s: string) => new TextEncoder().encode(s);
export function b64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function sealText(random: RandomBytes, key: Pick<SealKey, 'kid' | 'publicKey'>, context: string, text: string): string {
  // 48 random bytes, reduced to a valid private key by the library.
  const own = p256.utils.randomSecretKey(random(48));
  const epk = p256.getPublicKey(own, false);
  // The shared x coordinate, as WebCrypto's ECDH gives it.
  const secret = p256.getSharedSecret(own, fromB64url(key.publicKey), true).slice(1);
  const aes = hkdf(sha256, secret, epk, utf8(SEAL_INFO), 32);
  const iv = random(12);
  const ct = gcm(aes, iv, utf8(context)).encrypt(utf8(text));
  return `${SEAL_PREFIX}${[key.kid, b64url(epk), b64url(iv), b64url(ct)].join(':')}`;
}

export function sealBody(random: RandomBytes, key: Pick<SealKey, 'kid' | 'publicKey'>, context: string, body: unknown): unknown {
  if (Array.isArray(body) || !body || typeof body !== 'object') return body;
  return Object.fromEntries(Object.entries(body).map(([k, v]) => [k,
    typeof v === 'string' && v && (SEALED_FIELDS as readonly string[]).includes(k) ? sealText(random, key, context, v) : sealBody(random, key, context, v)]));
}
