/** The server's side of sealed passwords and one-time requests (scope SEC-02, SEC-03). See shared/seal.ts. */
import { createDecipheriv, createECDH, createHash, hkdfSync } from 'node:crypto';
import { SEAL_INFO, SEAL_PREFIX, SEALED_FIELDS } from '@kgp/shared';

/** How far a request's time stamp may be from the server's clock. One-time numbers are kept longer than this. */
export const REQUEST_WINDOW_MS = 5 * 60_000;

/** A P-256 private key worked out from a server secret, so every copy of the server has the same one and none is stored. */
export function derivePrivateKey(seed: Buffer, purpose: string): Buffer {
  for (let i = 0; ; i++) {
    const d = Buffer.from(hkdfSync('sha256', seed, 'kgp-console', `${purpose} ${i}`, 32));
    // Values outside the curve's range are refused by setPrivateKey (about once in 2^32): take the next.
    try { createECDH('prime256v1').setPrivateKey(d); return d; } catch { /* next */ }
  }
}

export class SealError extends Error {
  constructor(public code: 'SEAL_KEY_CHANGED' | 'SEAL_BROKEN' | 'SEAL_REQUIRED') { super(code); }
}

export class PasswordSeal {
  readonly kid: string;
  readonly publicKey: string;
  private ecdh = createECDH('prime256v1');

  constructor(seed: Buffer) {
    this.ecdh.setPrivateKey(derivePrivateKey(seed, 'password seal v1'));
    const pub = this.ecdh.getPublicKey();
    this.publicKey = pub.toString('base64url');
    this.kid = createHash('sha256').update(pub).digest('base64url').slice(0, 12);
  }

  open(sealed: string, context: string): string {
    const [kid, epk, iv, ct, ...rest] = sealed.slice(SEAL_PREFIX.length).split(':');
    if (!kid || !epk || !iv || !ct || rest.length) throw new SealError('SEAL_BROKEN');
    if (kid !== this.kid) throw new SealError('SEAL_KEY_CHANGED');
    try {
      const pub = Buffer.from(epk, 'base64url');
      const shared = this.ecdh.computeSecret(pub);
      const key = Buffer.from(hkdfSync('sha256', shared, pub, SEAL_INFO, 32));
      const data = Buffer.from(ct, 'base64url');
      const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
      d.setAAD(Buffer.from(context));
      d.setAuthTag(data.subarray(data.length - 16));
      return Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString('utf8');
    } catch {
      throw new SealError('SEAL_BROKEN');
    }
  }

  /** Opens every password field in a request body, in place. `required` refuses one that came unsealed. */
  openBody(body: unknown, context: string, required: boolean): void {
    if (Array.isArray(body) || !body || typeof body !== 'object') return;
    const o = body as Record<string, unknown>;
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string' && (SEALED_FIELDS as readonly string[]).includes(k)) {
        if (v.startsWith(SEAL_PREFIX)) o[k] = this.open(v, context);
        else if (required && v) throw new SealError('SEAL_REQUIRED');
      } else this.openBody(v, context, required);
    }
  }
}
