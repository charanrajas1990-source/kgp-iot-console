/**
 * Hosted demo only: sign-ins that every copy of the demo accepts.
 *
 * On Vercel, several copies of the demo run at once, each with its own in-memory data, and any request
 * may reach any copy. A session stored in one copy is unknown to the others, which sent people back to
 * the sign-in page. Here the cookie itself carries the session (who, its CSRF token, when it started and
 * ends), signed with HMAC-SHA256 under a key derived from DEMO_PASSWORD, so any copy can check it and no
 * one can forge or change it without that key. The cookie stays HttpOnly, Secure and SameSite.
 *
 * What a signed cookie cannot do: a sign-out or password change is applied on the copy that handled it,
 * and the browser drops its cookie; other copies accept a copied cookie until it expires. Acceptable for
 * a demo with simulated data and shared demo accounts; the real console keeps sessions on the server.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Db } from '../store/db.ts';
import { EphemeralRepo, type Session } from '../store/ephemeral.ts';

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const hash = (raw: string) => createHash('sha256').update(raw).digest('base64url');

/** The signing key for demo sessions. Same password, same key, in every copy. */
export function demoSessionKey(password: string): Buffer {
  return createHmac('sha256', password).update('kgp-console-demo session key v1').digest();
}

interface Payload { u: string; c: string; a: string; e: string; n: string }

export class SignedSessionRepo extends EphemeralRepo {
  private revoked = new Set<string>();
  private revokedBefore = new Map<string, string>();
  private kept = new Set<string>();

  constructor(db: Db, private key: Buffer) {
    super(db);
    if (key.length < 32) throw new Error('Demo session key too short');
  }

  private sign(body: string) { return createHmac('sha256', this.key).update(body).digest(); }

  override async createSession(s: Omit<Session, 'tokenHash'>): Promise<{ raw: string; session: Session }> {
    const p: Payload = { u: s.userId, c: s.csrfToken, a: s.createdAt, e: s.expiresAt, n: randomBytes(8).toString('base64url') };
    const body = `v1.${b64(JSON.stringify(p))}`;
    const raw = `${body}.${b64(this.sign(body))}`;
    return { raw, session: { ...s, tokenHash: hash(raw) } };
  }

  override async sessionForToken(raw: string): Promise<Session | null> {
    const parts = raw.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return null;
    const body = `${parts[0]}.${parts[1]}`;
    const given = Buffer.from(parts[2]!, 'base64url');
    const want = this.sign(body);
    if (given.length !== want.length || !timingSafeEqual(given, want)) return null;
    let p: Payload;
    try { p = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as Payload; } catch { return null; }
    if (typeof p.u !== 'string' || typeof p.c !== 'string' || typeof p.a !== 'string' || typeof p.e !== 'string') return null;
    const tokenHash = hash(raw);
    if (this.revoked.has(tokenHash)) return null;
    const before = this.revokedBefore.get(p.u);
    if (before && p.a <= before && !this.kept.has(tokenHash)) return null;
    // lastUsedAt "now": the idle refresh would have nothing to write; the session ends at `e`.
    return { tokenHash, userId: p.u, csrfToken: p.c, createdAt: p.a, lastUsedAt: new Date().toISOString(), expiresAt: p.e };
  }

  override async putSession(): Promise<void> { /* nothing stored: the cookie is the session */ }
  override async getSession(): Promise<Session | null> { return null; }
  override async touchSession(): Promise<void> { /* the end time is fixed in the cookie */ }
  override async deleteSession(tokenHash: string): Promise<void> { this.revoked.add(tokenHash); }
  override async deleteUserSessions(userId: string, exceptTokenHash?: string): Promise<number> {
    this.revokedBefore.set(userId, new Date().toISOString());
    if (exceptTokenHash) this.kept.add(exceptTokenHash);
    return 0;
  }
}
