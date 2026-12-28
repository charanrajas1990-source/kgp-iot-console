/**
 * The message broker for devices (client scope 14, DEP-02): MQTT with a password for each device.
 *
 *  - A device signs in with its device ID and the password made for it in the console. It can send only
 *    its own readings and replies, and hear only its own commands.
 *  - Devices come in through the encrypted door. The plain door is for the console's own server on the same
 *    machine, with a password of its own.
 *  - The open door (port 1883, asked for by the client) is for devices whose software cannot encrypt. The same
 *    passwords and limits count there, but whoever can watch the network can read what is sent.
 *  - Nothing is stored: no retained messages, and no command waits for a device that is away.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { MAX_MESSAGE_BYTES, SLUG_PATTERN } from '@kgp/shared';
import { Aedes, type Client } from 'aedes';
import { verifyPassword } from '../domain/password.ts';
import { SERVER_USER, SIGN_OUT_TOPIC } from '../mqtt/topic.ts';

export const secretHash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Wrong passwords for one device from one address, before that address has to wait. Then guessing leads nowhere. */
const WRONG_MAX = 10;
const WRONG_WAIT_MS = 60_000;

export interface BrokerOptions {
  /** The stored password hash of an active device, or null. */
  lookup(slug: string): Promise<string | null>;
  serverPassword: string;
  /** Certificate and key in PEM. Without it there is no door for devices. */
  tls?: { cert: string; key: string };
  tlsPort?: number;
  plainPort: number;
  /** The door for devices without encryption. Not given: there is none. */
  openPort?: number;
  /** A device's answer from the database is trusted this long. */
  cacheMs?: number;
  log?: (m: string) => void;
}

type Who = { server: true } | { server: false; slug: string };

/** Only a device's own topics, in the console's format or in the client's own devices' format (mqtt/client-devices.ts). */
export function mayUse(slug: string, topic: string, way: 'send' | 'hear'): boolean {
  const p = topic.split('/');
  if ((p[1] ?? '').toLowerCase() !== slug) return false;
  const rest = p.slice(2).join('/');
  const allowed: Record<string, { send: string[]; hear: string[] }> = {
    devices: { send: ['telemetry', 'status'], hear: ['command', 'telemetry/command'] },
    device: { send: ['telemetry', 'status'], hear: ['command'] },
    streetlight: { send: ['status', 'alert'], hear: ['control', 'ota'] },
  };
  return Object.hasOwn(allowed, p[0]!) && allowed[p[0]!]![way].includes(rest);
}

export interface Broker {
  tlsPort: number | undefined;
  plainPort: number;
  openPort: number | undefined;
  devices(): number;
  setCertificate(tls: { cert: string; key: string }): void;
  close(): Promise<void>;
}

export async function startBroker(o: BrokerOptions): Promise<Broker> {
  const log = o.log ?? (() => {});
  const who = new Map<Client, Who>();
  const bySlug = new Map<string, Client>();
  const cache = new Map<string, { hash: string | null; until: number }>();
  const serverHash = secretHash(o.serverPassword);

  // The slow check is done once for each password: after a restart many devices sign in together.
  const proven = new Map<string, { stored: string; hash: string }>();
  const isRight = async (slug: string, password: Buffer, stored: string) => {
    const hash = secretHash(password);
    if (!stored.startsWith('scrypt$')) return same(hash, stored);
    const known = proven.get(slug);
    if (known?.stored === stored && same(known.hash, hash)) return true;
    if (!(await verifyPassword(password.toString('utf8'), stored))) return false;
    proven.set(slug, { stored, hash });
    return true;
  };
  const wrong = new Map<string, { count: number; until: number }>();
  const mustWait = (key: string) => { const w = wrong.get(key); return Boolean(w && w.until > Date.now() && w.count >= WRONG_MAX); };
  const countWrong = (key: string) => {
    const w = wrong.get(key);
    if (wrong.size > 10_000) wrong.clear();
    if (w && w.until > Date.now()) w.count++; else wrong.set(key, { count: 1, until: Date.now() + WRONG_WAIT_MS });
  };

  const hashOf = async (slug: string) => {
    const hit = cache.get(slug);
    if (hit && hit.until > Date.now()) return hit.hash;
    const hash = await o.lookup(slug);
    if (cache.size > 10_000) cache.clear(); // guesses at names must not fill the memory
    cache.set(slug, { hash, until: Date.now() + (o.cacheMs ?? 30_000) });
    return hash;
  };

  const aedes = await Aedes.createBroker({
    id: 'kgp-console-broker',
    connectTimeout: 15_000,
    maximumPacketSize: 2 * MAX_MESSAGE_BYTES,
    maxSubscriptions: 20,
    authenticate: (client, username, password, done) => {
      const refuse = () => done(Object.assign(new Error('Not authorized'), { returnCode: 5 }) as never, null);
      const socket = client.conn as Socket & { kgpLocal?: boolean };
      if (username === SERVER_USER) {
        if (!socket.kgpLocal || !password || !same(secretHash(password as Buffer), serverHash)) return refuse();
        who.set(client, { server: true });
        return done(null, true);
      }
      const slug = (username ?? '').toLowerCase();
      // The connection name must be the device's own ID, so nobody can push another device off the line.
      if (!SLUG_PATTERN.test(slug) || !password || client.id.toLowerCase() !== slug) return refuse();
      const from = `${slug} ${socket.remoteAddress ?? ''}`;
      if (mustWait(from)) return refuse();
      countWrong(from); // counted before the check, so many guesses at the same moment count too
      hashOf(slug).then(async (hash) => {
        if (!hash || !(await isRight(slug, password as Buffer, hash))) { log(`refused ${slug}: wrong or missing password`); return refuse(); }
        wrong.delete(from);
        who.set(client, { server: false, slug });
        bySlug.set(slug, client);
        done(null, true);
      }, (err: Error) => { log(`sign-in of ${slug} could not be checked: ${err.message}`); refuse(); });
    },
    authorizePublish: (client, packet, done) => {
      const w = client && who.get(client);
      packet.retain = false;
      if (!w) return done(new Error('Not signed in'));
      if (w.server) {
        if (packet.topic.startsWith(SIGN_OUT_TOPIC)) {
          const slug = packet.topic.slice(SIGN_OUT_TOPIC.length);
          cache.delete(slug);
          for (const k of wrong.keys()) if (k.startsWith(`${slug} `)) wrong.delete(k);
          const c = bySlug.get(slug);
          if (c) { log(`${slug} signed out by the console`); c.close(); }
        }
        return done(null);
      }
      if (!mayUse(w.slug, packet.topic, 'send')) { log(`${w.slug} may not send to another topic`); return done(new Error('Not allowed')); }
      done(null);
    },
    authorizeSubscribe: (client, sub, done) => {
      const w = who.get(client);
      if (w?.server) return done(null, sub);
      // null: this one subscription is refused, the connection stays.
      done(null, w && mayUse(w.slug, sub.topic, 'hear') ? sub : null);
    },
  });
  aedes.on('clientDisconnect', (c) => { const w = who.get(c); who.delete(c); if (w && !w.server && bySlug.get(w.slug) === c) bySlug.delete(w.slug); });
  aedes.on('clientError', (c, err) => log(`${c.id}: ${err.message}`));
  aedes.on('connectionError', (_c, err) => log(`connection ended: ${err.message}`));

  const listen = (s: Server, port: number, host: string) => new Promise<number>((ok, fail) => s.once('error', fail).listen(port, host, () => ok((s.address() as { port: number }).port)));
  const plain = createServer((s) => { (s as Socket & { kgpLocal?: boolean }).kgpLocal = true; aedes.handle(s); });
  const plainPort = await listen(plain, o.plainPort, '127.0.0.1');
  let secure: TlsServer | undefined;
  let tlsPort: number | undefined;
  if (o.tls) {
    secure = createTlsServer({ ...o.tls, minVersion: 'TLSv1.2', handshakeTimeout: 20_000 }, (s) => aedes.handle(s));
    secure.maxConnections = 5000;
    secure.on('tlsClientError', () => undefined); // port scanners
    tlsPort = await listen(secure, o.tlsPort ?? 8883, '0.0.0.0');
  }
  // Not marked as local: the console's own name and password are refused here.
  let open: Server | undefined;
  let openPort: number | undefined;
  if (o.openPort !== undefined) {
    open = createServer((s) => aedes.handle(s));
    open.maxConnections = 5000;
    openPort = await listen(open, o.openPort, '0.0.0.0');
  }
  return {
    plainPort, tlsPort, openPort,
    devices: () => bySlug.size,
    setCertificate: (tls) => secure?.setSecureContext({ ...tls, minVersion: 'TLSv1.2' }),
    close: async () => {
      await new Promise<void>((ok) => aedes.close(() => ok()));
      for (const s of [plain, secure, open]) if (s) await new Promise<void>((ok) => s.close(() => ok()));
    },
  };
}
