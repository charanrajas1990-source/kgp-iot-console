import { readGps, SLUG_PATTERN, type CommandAction } from '@kgp/shared';
import type { CommandPublisher, PublishResult } from './publisher.ts';
import type { ExtraSubscription } from './bridge.ts';

/**
 * The client's own device software talks in two formats of its own. This is the only code that knows
 * them; the rest of the server sees the console's standard messages (packages/shared/src/adapter.ts).
 *
 *   street light   streetlight/{id}/status   readings every 5 s, with "relay" = the lamp is on
 *                  streetlight/{id}/alert    what it says about itself
 *                  streetlight/{id}/control  commands to it
 *   small sensors  device/{id}/telemetry     water quality, tank, parking, dustbin: flat JSON
 *                  device/{id}/status        "online" and warnings
 *
 * Left out on purpose: numbers the device software makes up (water: dissolved oxygen and conductivity;
 * dustbin: humidity; parking: stay and peak hours), and the SIM's private numbers, which are never stored or logged.
 */
type Format = 'light' | 'sensor';
interface Known { id: string; format: Format; relay?: boolean }
interface Pending { commandId: string; until: number; want: 'on' | 'off' | 'restart' }
export interface StandardMessage { topic: string; payload: string }

export const CLIENT_FILTERS = {
  telemetry: ['streetlight/+/status', 'device/+/telemetry'],
  status: ['streetlight/+/alert', 'device/+/status'],
} as const;

const TOPIC = /^(streetlight|device)\/([^/]+)\/(status|alert|telemetry)$/;
const COMMAND_TOPIC = /^devices\/([^/]+)\/(?:telemetry\/)?command$/;
/** An answer this long after the time limit still shows as "replied late". */
const LATE_MS = 60_000;
/** A warning repeated with every reading is kept once an hour, not every 5 seconds. */
const REPEAT_MS = 3600_000;

const LIGHT = { voltage: 'voltage', current: 'current', power: 'load', energy: 'energy', pf: 'pf', temperature: 'temp', frequency: 'freq', door: 'door' };
/** Recognised by the first field; no two kinds share it. */
const SENSORS: Record<string, string>[] = [
  { pH: 'ph', tds: 'tds', turbidity: 'turbidity', temperature: 'temp', status: 'status' },
  { waterLevel: 'level', waterVolume: 'volume', capacity: 'capacity', motorStatus: 'pump' },
  { totalSlots: 'total', occupiedSlots: 'occupied', freeSlots: 'available', occupancyRate: 'occupancy' },
  { fillLevel: 'fill', capacity: 'capacity', temperature: 'temp', gasLevel: 'gasLevel', odorLevel: 'odorLevel' },
];

const pick = (body: Record<string, unknown>, map: Record<string, string>) =>
  Object.fromEntries(Object.entries(map).filter(([from]) => body[from] !== undefined)
    .map(([from, to]) => [to, from === 'door' && typeof body[from] === 'boolean' ? (body[from] ? 'Open' : 'Closed') : from === 'motorStatus' && typeof body[from] === 'string' ? (body[from] as string).toUpperCase() : body[from]]));

function readObject(text: string): Record<string, unknown> | null {
  try {
    const b: unknown = JSON.parse(text);
    return b && typeof b === 'object' && !Array.isArray(b) ? b as Record<string, unknown> : null;
  } catch { return null; }
}

export class ClientDevices {
  private known = new Map<string, Known>();
  private pending = new Map<string, Pending>();
  private said = new Map<string, { text: string; at: number }>();
  /** Lights a schedule or rule switched by hand mode; the next schedule sent puts them back in auto. */
  private forced = new Set<string>();
  constructor(private now: () => number = Date.now) {}

  /** A message from a device, as the console's standard messages. */
  read(topic: string, payload: Uint8Array | string): StandardMessage[] {
    const m = TOPIC.exec(topic);
    if (!m) return [];
    const [, root, id, kind] = m as unknown as [string, string, string, string];
    const slug = id.toLowerCase();
    if (!SLUG_PATTERN.test(slug)) return [];
    const format: Format = root === 'streetlight' ? 'light' : 'sensor';
    const text = typeof payload === 'string' ? payload : Buffer.from(payload).toString('utf8');
    const body = readObject(text);
    const prev = this.known.get(slug);
    const known: Known = prev?.format === format && prev.id === id ? prev : { id, format };
    this.known.set(slug, known);
    return kind === (format === 'light' ? 'status' : 'telemetry') ? this.reading(slug, known, body, text.length) : this.saying(slug, body, text);
  }

  private reading(slug: string, known: Known, b: Record<string, unknown> | null, size: number): StandardMessage[] {
    const topic = `devices/${slug}/telemetry`;
    // The original is not passed on: it can hold the SIM's private numbers.
    if (!b) return [{ topic, payload: `(unreadable message, ${size} characters)` }];
    const map = known.format === 'light' ? LIGHT : SENSORS.find((s) => b[Object.keys(s)[0]!] !== undefined);
    const gps = readGps(b);
    const out = [{ topic, payload: JSON.stringify({ device: known.id, values: map ? pick(b, map) : {}, ...lightInfo(known.format, b), ...(gps ? { gps } : {}) }) }];
    if (known.format === 'light' && typeof b.relay === 'boolean') {
      known.relay = b.relay;
      // The light does not answer commands, but its next reading shows whether the lamp switched.
      out.push(...this.answer(slug, b.relay ? 'on' : 'off'));
    }
    return out;
  }

  private saying(slug: string, b: Record<string, unknown> | null, text: string): StandardMessage[] {
    const answered = b?.restart === 'initiated' ? this.answer(slug, 'restart') : [];
    const last = this.said.get(slug);
    if (last?.text === text && this.now() - last.at < REPEAT_MS) return answered;
    this.said.set(slug, { text, at: this.now() });
    return [{ topic: `devices/${slug}/status`, payload: text }, ...answered];
  }

  private answer(slug: string, did: Pending['want']): StandardMessage[] {
    const p = this.pending.get(slug);
    if (!p) return [];
    if (this.now() > p.until + LATE_MS) { this.pending.delete(slug); return []; }
    if (p.want !== did) return [];
    this.pending.delete(slug);
    return [{ topic: `devices/${slug}/status`, payload: JSON.stringify({ commandId: p.commandId, result: 'ok' }) }];
  }

  /** Why this device's software cannot do something, or undefined when it can. */
  cannot(slug: string, action: CommandAction): string | undefined {
    const k = this.known.get(slug);
    if (!k) return undefined;
    if (k.format === 'sensor') return 'This device’s own software takes no commands from the console.';
    return action === 'interval' ? 'This light’s own software always reports every 5 seconds.' : undefined;
  }

  /** A standard command in the light's own words. Null when the device speaks the standard format. */
  write(topic: string, payload: string): (Partial<StandardMessage> & { result?: PublishResult }) | null {
    const slug = COMMAND_TOPIC.exec(topic)?.[1];
    const k = slug ? this.known.get(slug) : undefined;
    if (!slug || !k) return null;
    const c = readObject(payload) ?? { action: payload.toLowerCase() };
    const action = String(c.action);
    if (action === 'ota') throw new Error('this device’s own software does not report its version or check the file, so an update could never be confirmed');
    const no = this.cannot(slug, action as CommandAction);
    if (no) throw new Error(no);
    const to = (body: unknown, unconfirmed?: string) => ({ topic: `streetlight/${k.id}/control`, payload: JSON.stringify(body), ...(unconfirmed ? { result: { unconfirmed } } : {}) });
    const expect = (want: Pending['want']) => {
      if (typeof c.commandId === 'string') this.pending.set(slug, { commandId: c.commandId, want, until: Date.parse(String(c.expiresAt)) || this.now() });
    };
    switch (action) {
      case 'on': case 'off':
        expect(action);
        // From a schedule or rule: a lamp that is already right stays in auto; its next reading confirms it.
        if (c.keepMode && k.relay === (action === 'on')) return {};
        if (c.keepMode) this.forced.add(slug); else this.forced.delete(slug);
        return to({ action: action === 'on' ? 'manual_on' : 'manual_off' });
      case 'auto':
        this.forced.delete(slug);
        return to({ action: 'auto' }, 'This light does not report its mode, so the console cannot confirm it.');
      case 'reboot':
        expect('restart');
        return to({ action: 'restart' });
      case 'schedule': {
        const on = clock(c.on), off = clock(c.off);
        if (!on || !off) throw new Error('this light needs both an ON and an OFF time');
        const back = this.forced.delete(slug);
        return to({ ...(back ? { action: 'auto' } : {}), on_hour: on[0], on_min: on[1], off_hour: off[0], off_min: off[1] },
          'This light does not repeat its times back, so the console cannot confirm them.');
      }
      default: throw new Error('this light’s own software does not know this command');
    }
  }
}

function lightInfo(format: Format, b: Record<string, unknown>) {
  if (format !== 'light') return {};
  const sim = (b.simCard as { operator?: unknown } | undefined)?.operator;
  // The modem gives 0 to 31 (99 = unknown); the console shows dBm.
  const rssi = typeof b.signal === 'number' && b.signal >= 0 && b.signal <= 31 ? 2 * b.signal - 113 : undefined;
  return { info: { ...(typeof sim === 'string' && sim !== 'Unknown' ? { sim } : {}), ...(rssi !== undefined ? { rssi } : {}) } };
}

function clock(v: unknown): [number, number] | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? ''));
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** What the receiver listens to for these devices, handed on in the standard format. */
export function clientSubscriptions(devices: ClientDevices, onReading: (m: StandardMessage) => Promise<unknown>, onStatus: (m: StandardMessage) => Promise<unknown>): ExtraSubscription[] {
  const handle = async (topic: string, payload: Uint8Array) => {
    for (const m of devices.read(topic, payload)) await (m.topic.endsWith('/telemetry') ? onReading(m) : onStatus(m));
  };
  return [...CLIENT_FILTERS.telemetry, ...CLIENT_FILTERS.status].map((filter) => ({ filter, handle }));
}

/** Sends each command in the words the device understands. */
export class TranslatingPublisher implements CommandPublisher {
  constructor(private inner: CommandPublisher, private devices: ClientDevices) {}
  async publish(topic: string, payload: string): Promise<PublishResult | void> {
    const own = this.devices.write(topic, payload);
    if (!own) return this.inner.publish(topic, payload);
    if (own.topic && own.payload) await this.inner.publish(own.topic, own.payload);
    return own.result;
  }
  cannot(slug: string, action: CommandAction) { return this.devices.cannot(slug, action); }
  connected() { return this.inner.connected?.() ?? true; }
  get unavailable() { return this.inner.unavailable; }
}
