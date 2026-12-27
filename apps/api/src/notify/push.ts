/**
 * Phone notifications (scope ALT-06, APR-03) by Web Push: the installed app or browser that a person
 * allowed. The message is encrypted for that one browser; the push service only passes it on.
 */
import { createECDH } from 'node:crypto';
import { sendNotification } from 'web-push';
import { derivePrivateKey } from '../http/seal.ts';
import type { Stores } from '../store/index.ts';

export interface PushMessage { title: string; body: string; /** A page of the console. */ url: string; tag?: string }
export interface PushChannel {
  readonly publicKey: string;
  /** Returns how many devices the push services accepted it for. */
  send(userIds: string[], m: PushMessage): Promise<number>;
}

/** Browsers name the address to call, so only the real push services are ever called. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /\.push\.apple\.com$/, /\.notify\.windows\.com$/];
export function allowedPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.port && !u.username && endpoint.length <= 1000 && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch { return false; }
}

export type PushTransport = (sub: { endpoint: string; keys: { p256dh: string; auth: string } }, payload: string) => Promise<void>;

export class WebPush implements PushChannel {
  readonly publicKey: string;
  private transport: PushTransport;
  constructor(private stores: Pick<Stores, 'push'>, seed: Buffer, subject: string, private log: (m: string) => void = () => {}, transport?: PushTransport) {
    const d = derivePrivateKey(seed, 'web push v1');
    const e = createECDH('prime256v1');
    e.setPrivateKey(d);
    this.publicKey = e.getPublicKey().toString('base64url');
    const vapidDetails = { subject: subject.startsWith('https://') ? subject : 'https://console.example.invalid', publicKey: this.publicKey, privateKey: d.toString('base64url') };
    this.transport = transport ?? (async (sub, payload) => { await sendNotification(sub, payload, { vapidDetails, TTL: 12 * 3600, urgency: 'high', timeout: 10_000 }); });
  }

  async send(userIds: string[], m: PushMessage): Promise<number> {
    const payload = JSON.stringify({ title: m.title.slice(0, 120), body: m.body.slice(0, 400), url: m.url, ...(m.tag ? { tag: m.tag } : {}) });
    const subs = (await Promise.all([...new Set(userIds)].map((id) => this.stores.push.forUser(id)))).flat();
    const done = await Promise.all(subs.map(async (s) => {
      try {
        await this.transport({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
        return true;
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        // The person removed the app or took the permission back.
        if (status === 404 || status === 410) await this.stores.push.delete(s.userId, s.endpoint);
        else this.log(`push failed: ${status ?? (err as Error).name}`);
        return false;
      }
    }));
    return done.filter(Boolean).length;
  }
}
