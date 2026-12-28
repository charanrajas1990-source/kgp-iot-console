import { BatchGetCommand, DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { isConditionFailed, type Db } from './db.ts';

export interface Site {
  id: string;
  name: string;
  order: number;
  createdAt: string;
  billingName?: string;
  billingAddress?: string;
  lat?: number;
  lng?: number;
}

export interface Device {
  id: string;
  slug: string;
  name: string;
  typeKey: string;
  siteId: string;
  network: 'WiFi' | 'LTE';
  vendor?: string;
  expectedIntervalSec: number;
  commandMode: 'legacy' | 'json';
  capabilities: { reboot: boolean; ota: boolean };
  simulated: boolean;
  createdAt: string;
  archivedAt?: string;
  lat?: number;
  lng?: number;
  /** Idle speed and live window (scope 1.9); expectedIntervalSec is the live speed. */
  idleIntervalSec?: number;
  liveFrom?: string;
  liveTo?: string;
  /** Set when an Admin gave this device its own speeds; a type-wide change then leaves it alone. */
  intervalCustom?: boolean;
  /** When its photo was last set; the pictures are items of their own. */
  photoAt?: string;
}

export type DeviceMode = 'auto' | 'on' | 'off';

export interface DeviceState {
  deviceId: string;
  values: Record<string, number | string>;
  /** Current mode, set when a command is confirmed (or sent, for Auto and old firmware). */
  mode?: DeviceMode;
  modeAt?: string;
  /** Live view: asked to report faster until then. */
  liveViewUntil?: string;
  /** The reporting speed last sent to the device, so a change of window is sent once. */
  sentIntervalSec?: number;
  info?: { firmware?: string; simOperator?: string; signal?: number };
  /** The last position the device's own GPS gave. */
  gps?: { lat: number; lng: number; at: string };
  lastSeenAt?: string;
  /** Time of the reading currently shown (device time if sent, else receive time). */
  lastAt?: string;
}

export interface DeviceWithState {
  device: Device;
  state: DeviceState;
}

const devPk = (id: string) => `DEV#${id}`;

function stripKeys<T>(item: Record<string, unknown>): T {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, GSI2PK: _e, GSI2SK: _f, entity: _g, ...rest } = item;
  return rest as T;
}

export class SiteRepo {
  constructor(private db: Db) {}

  /** Seeding and tests: writes the site as given (idempotent). */
  async put(site: Site): Promise<void> {
    await this.reserveName(site.name, site.id);
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: this.item(site) }));
  }

  async get(id: string): Promise<Site | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `SITE#${id}`, SK: 'META' } }));
    return r.Item ? stripKeys<Site>(r.Item) : null;
  }

  /** Creates a site, reserving its name so two sites cannot share one. */
  async create(site: Site): Promise<void> {
    await this.reserveName(site.name, site.id);
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main, Item: this.item(site), ConditionExpression: 'attribute_not_exists(PK)',
      }));
    } catch (err) {
      await this.releaseName(site.name);
      throw err;
    }
  }

  async update(prev: Site, next: Site): Promise<void> {
    const renamed = prev.name.trim().toLowerCase() !== next.name.trim().toLowerCase();
    if (renamed) await this.reserveName(next.name, next.id);
    try {
      await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: this.item(next), ConditionExpression: 'attribute_exists(PK)' }));
    } catch (err) {
      if (renamed) await this.releaseName(next.name);
      throw err;
    }
    if (renamed) await this.releaseName(prev.name);
  }

  async delete(site: Site): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `SITE#${site.id}`, SK: 'META' }, ConditionExpression: 'attribute_exists(PK)' }));
    await this.releaseName(site.name);
  }

  private item(site: Site) {
    return { PK: `SITE#${site.id}`, SK: 'META', GSI1PK: 'SITES', GSI1SK: `${String(site.order).padStart(4, '0')}#${site.name}`, entity: 'site', ...site };
  }

  private async reserveName(name: string, siteId: string) {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.main, Item: { PK: `SITENAME#${name.trim().toLowerCase()}`, SK: 'SITENAME', siteId },
      ConditionExpression: 'attribute_not_exists(PK) OR siteId = :id', ExpressionAttributeValues: { ':id': siteId },
    })).catch((err) => {
      if (isConditionFailed(err)) throw new NameTakenError('A site with this name already exists.');
      throw err;
    });
  }

  private async releaseName(name: string) {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `SITENAME#${name.trim().toLowerCase()}`, SK: 'SITENAME' } }));
  }

  async list(): Promise<Site[]> {
    const out: Site[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'SITES' }, ExclusiveStartKey,
      }));
      r.Items?.forEach((i) => out.push(stripKeys<Site>(i)));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
}

export class DeviceRepo {
  constructor(private db: Db) {}

  /** Creates a device. The slug (the MQTT topic id) is reserved first so it can never be taken twice. */
  async create(device: Device): Promise<void> {
    const t = this.db.t.main;
    await this.db.doc.send(new PutCommand({
      TableName: t,
      Item: { PK: `SLUG#${device.slug}`, SK: 'SLUG', deviceId: device.id },
      ConditionExpression: 'attribute_not_exists(PK)',
    })).catch((err) => {
      if (isConditionFailed(err)) throw new SlugTakenError(device.slug);
      throw err;
    });
    try {
      await this.db.doc.send(new PutCommand({
        TableName: t,
        Item: { PK: devPk(device.id), SK: 'META', GSI1PK: `SITE#${device.siteId}`, GSI1SK: `DEV#${device.id}#META`, entity: 'device', ...device },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
      await this.db.doc.send(new PutCommand({
        TableName: t,
        Item: { PK: devPk(device.id), SK: 'STATE', GSI1PK: `SITE#${device.siteId}`, GSI1SK: `DEV#${device.id}#STATE`, entity: 'state', deviceId: device.id, values: {} },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
    } catch (err) {
      await this.db.doc.send(new DeleteCommand({ TableName: t, Key: { PK: `SLUG#${device.slug}`, SK: 'SLUG' } }));
      throw err;
    }
  }

  async get(id: string): Promise<DeviceWithState | null> {
    const t = this.db.t.main;
    const r = await this.db.doc.send(new BatchGetCommand({
      RequestItems: { [t]: { Keys: [{ PK: devPk(id), SK: 'META' }, { PK: devPk(id), SK: 'STATE' }] } },
    }));
    const items = r.Responses?.[t] ?? [];
    const meta = items.find((i) => i.SK === 'META');
    if (!meta) return null;
    const state = items.find((i) => i.SK === 'STATE');
    return { device: stripKeys<Device>(meta), state: state ? stripKeys<DeviceState>(state) : { deviceId: id, values: {} } };
  }

  async idForSlug(slug: string): Promise<string | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `SLUG#${slug}`, SK: 'SLUG' } }));
    return (r.Item?.deviceId as string | undefined) ?? null;
  }

  async getMeta(id: string): Promise<Device | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: devPk(id), SK: 'META' } }));
    return r.Item ? stripKeys<Device>(r.Item) : null;
  }

  /** All devices of one site with their latest state, from one index query (no scan). */
  async listBySite(siteId: string): Promise<DeviceWithState[]> {
    const metas = new Map<string, Device>();
    const states = new Map<string, DeviceState>();
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :p AND begins_with(GSI1SK, :d)',
        ExpressionAttributeValues: { ':p': `SITE#${siteId}`, ':d': 'DEV#' }, ExclusiveStartKey,
      }));
      for (const i of r.Items ?? []) {
        if (i.SK === 'META') metas.set(i.id as string, stripKeys<Device>(i));
        else if (i.SK === 'STATE') states.set(i.deviceId as string, stripKeys<DeviceState>(i));
      }
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return [...metas.values()].map((device) => ({ device, state: states.get(device.id) ?? { deviceId: device.id, values: {} } }));
  }

  /**
   * Saves edited fields. The slug never changes here: it is the device's MQTT topic.
   * When the site changes, the latest-state item moves with it so site queries stay correct.
   */
  async update(prev: Device, next: Device): Promise<void> {
    if (next.slug !== prev.slug || next.id !== prev.id) throw new Error('slug and id cannot change');
    const t = this.db.t.main;
    await this.db.doc.send(new PutCommand({
      TableName: t,
      Item: { PK: devPk(next.id), SK: 'META', GSI1PK: `SITE#${next.siteId}`, GSI1SK: `DEV#${next.id}#META`, entity: 'device', ...next },
      ConditionExpression: 'attribute_exists(PK)',
    }));
    if (next.siteId !== prev.siteId) {
      await this.db.doc.send(new UpdateCommand({
        TableName: t, Key: { PK: devPk(next.id), SK: 'STATE' },
        UpdateExpression: 'SET GSI1PK = :p', ConditionExpression: 'attribute_exists(PK)',
        ExpressionAttributeValues: { ':p': `SITE#${next.siteId}` },
      }));
    }
  }

  /** The photo in its two sizes, base64 JPEG. Kept apart from the device, so lists stay small. */
  async putPhoto(id: string, photo: { full: string; small: string }): Promise<void> {
    for (const size of ['full', 'small'] as const) await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: devPk(id), SK: `PHOTO#${size}`, data: photo[size] } }));
  }
  async photo(id: string, size: 'full' | 'small'): Promise<Buffer | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: devPk(id), SK: `PHOTO#${size}` } }));
    return typeof r.Item?.data === 'string' ? Buffer.from(r.Item.data, 'base64') : null;
  }
  async deletePhoto(id: string): Promise<void> {
    for (const size of ['full', 'small']) await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: devPk(id), SK: `PHOTO#${size}` } }));
  }

  /** How many devices (archived included) belong to a site, from the site index. */
  async countBySite(siteId: string): Promise<number> {
    let n = 0;
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1', Select: 'COUNT',
        KeyConditionExpression: 'GSI1PK = :p AND begins_with(GSI1SK, :d)',
        FilterExpression: 'SK = :meta',
        ExpressionAttributeValues: { ':p': `SITE#${siteId}`, ':d': 'DEV#', ':meta': 'META' }, ExclusiveStartKey,
      }));
      n += r.Count ?? 0;
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return n;
  }

  /**
   * Applies accepted readings to the latest state, but only if this reading is not older than the
   * one shown. Returns false when the reading was older (it is still kept in history).
   */
  async applyReading(deviceId: string, at: string, receivedAt: string, values: Record<string, number | string>, info?: DeviceState['info'], gps?: { lat: number; lng: number }): Promise<boolean> {
    const names: Record<string, string> = { '#values': 'values' };
    const vals: Record<string, unknown> = { ':at': at, ':seen': receivedAt };
    const sets = ['lastAt = :at', 'lastSeenAt = :seen'];
    if (info) { names['#info'] = 'info'; vals[':info'] = info; sets.push('#info = :info'); }
    if (gps) { names['#gps'] = 'gps'; vals[':gps'] = { ...gps, at }; sets.push('#gps = :gps'); }
    Object.entries(values).forEach(([k, v], i) => {
      names[`#k${i}`] = k;
      vals[`:v${i}`] = v;
      sets.push(`#values.#k${i} = :v${i}`);
    });
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: devPk(deviceId), SK: 'STATE' },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(lastAt) OR lastAt <= :at)',
        ExpressionAttributeNames: names, ExpressionAttributeValues: vals,
      }));
      return true;
    } catch (err) {
      if (!isConditionFailed(err)) throw err;
    }
    // Older reading: the device is still alive, so last seen moves forward.
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: devPk(deviceId), SK: 'STATE' },
      UpdateExpression: 'SET lastSeenAt = :seen',
      ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(lastSeenAt) OR lastSeenAt < :seen)',
      ExpressionAttributeValues: { ':seen': receivedAt },
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
    return false;
  }

  async setMode(deviceId: string, mode: DeviceMode, at: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: devPk(deviceId), SK: 'STATE' },
      UpdateExpression: 'SET #m = :m, modeAt = :at', ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#m': 'mode' }, ExpressionAttributeValues: { ':m': mode, ':at': at },
    }));
  }

  async setSentInterval(deviceId: string, sec: number): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: devPk(deviceId), SK: 'STATE' },
      UpdateExpression: 'SET sentIntervalSec = :s', ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeValues: { ':s': sec },
    }));
  }

  async setLiveView(deviceId: string, until: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: devPk(deviceId), SK: 'STATE' },
      UpdateExpression: 'SET liveViewUntil = :u', ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeValues: { ':u': until },
    }));
  }

  /**
   * Removes a device that never reported. Refused (false) when it has reported in the meantime.
   * Its ID becomes free again, so a mistyped ID can be entered correctly.
   */
  async delete(device: Device): Promise<boolean> {
    const t = this.db.t.main;
    try {
      await this.db.doc.send(new DeleteCommand({ TableName: t, Key: { PK: devPk(device.id), SK: 'STATE' }, ConditionExpression: 'attribute_not_exists(lastSeenAt)' }));
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
    await this.deletePhoto(device.id);
    await this.db.doc.send(new DeleteCommand({ TableName: t, Key: { PK: devPk(device.id), SK: 'META' } }));
    await this.db.doc.send(new DeleteCommand({ TableName: t, Key: { PK: `SLUG#${device.slug}`, SK: 'SLUG' } }));
    return true;
  }
}

export class NameTakenError extends Error {}


export class SlugTakenError extends Error {
  constructor(public slug: string) {
    super(`The device id "${slug}" is already used by another device.`);
  }
}
