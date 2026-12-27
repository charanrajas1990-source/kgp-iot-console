/**
 * Firmware files and update jobs (scope 2), in the main table. A file is kept in pieces under its
 * version, so it needs no other storage; the table is encrypted and backed up like everything else.
 */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { UpdateStage } from '@kgp/shared';
import { deleteKeys, isConditionFailed, type Db } from './db.ts';

export interface Firmware {
  /** `<typeKey>-<version>`: a version number exists once per type, for good. */
  id: string;
  typeKey: string;
  version: string;
  notes: string;
  fileName: string;
  size: number;
  sha256: string;
  chip: string;
  parts: number;
  uploadedById: string;
  uploadedByName: string;
  uploadedAt: string;
  /** False while the pieces are being written; such a file is not shown. */
  ready: boolean;
  pushedAt?: string;
  deletedAt?: string;
}

export interface UpdateJob {
  id: string;
  firmwareId: string;
  typeKey: string;
  version: string;
  reason: string;
  waitMin: number;
  createdAt: string;
  createdById: string;
  createdByName: string;
  /** The approval that allowed it, when one was needed. */
  approvalId?: string;
}

export interface UpdateDevice {
  jobId: string;
  deviceId: string;
  deviceName: string;
  slug: string;
  siteId: string;
  siteName: string;
  test: boolean;
  stage: UpdateStage;
  tries: number;
  fromVersion?: string;
  progress?: number;
  detail?: string;
  /** Changes with every try: a late answer to an earlier try is ignored. */
  commandId?: string;
  /** SHA-256 of the secret in the download address. The address itself is only ever sent to the device. */
  linkHash?: string;
  startedAt?: string;
  installingAt?: string;
  deadline?: string;
  endedAt?: string;
}

const PART = 300 * 1024; // an item may be at most 400 KB
const strip = <T>(i: Record<string, unknown>): T => {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, entity: _e, ...rest } = i;
  return rest as T;
};
const OPEN = new Set<UpdateStage>(['queued', 'starting', 'downloading', 'installing']);

export class UpdateRepo {
  constructor(private db: Db) {}
  private get T() { return this.db.t.main; }

  private async query(input: Record<string, unknown>): Promise<Record<string, unknown>[]> {
    const out: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({ TableName: this.T, ...input, ...(start ? { ExclusiveStartKey: start } : {}) } as never));
      out.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /** False when this version number was ever used for the type, also by a deleted file. */
  async addFirmware(f: Omit<Firmware, 'parts' | 'ready'>, file: Buffer): Promise<boolean> {
    const parts = Math.ceil(file.length / PART);
    const key = { PK: `FW#${f.id}`, SK: 'META' };
    try {
      // An upload that broke off half-way leaves `ready: false` and may be done again.
      await this.db.doc.send(new PutCommand({
        TableName: this.T, Item: { ...key, GSI1PK: 'FIRMWARE', GSI1SK: f.id, entity: 'firmware', ...f, parts, ready: false },
        ConditionExpression: 'attribute_not_exists(PK) OR #r = :no', ExpressionAttributeNames: { '#r': 'ready' }, ExpressionAttributeValues: { ':no': false },
      }));
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
    for (let i = 0; i < parts; i++) {
      await this.db.doc.send(new PutCommand({ TableName: this.T, Item: { PK: key.PK, SK: `PART#${String(i).padStart(3, '0')}`, data: file.subarray(i * PART, (i + 1) * PART) } }));
    }
    // Only if the metadata is still this upload's: two people uploading the same number cannot mix files.
    await this.db.doc.send(new UpdateCommand({
      TableName: this.T, Key: key, UpdateExpression: 'SET #r = :yes', ConditionExpression: '#s = :s AND #r = :no',
      ExpressionAttributeNames: { '#r': 'ready', '#s': 'sha256' }, ExpressionAttributeValues: { ':yes': true, ':no': false, ':s': f.sha256 },
    }));
    return true;
  }

  async firmware(id: string): Promise<Firmware | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.T, Key: { PK: `FW#${id}`, SK: 'META' } }));
    const f = r.Item ? strip<Firmware>(r.Item) : null;
    return f?.ready && !f.deletedAt ? f : null;
  }

  async listFirmware(): Promise<Firmware[]> {
    const all = await this.query({ IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'FIRMWARE' } });
    return all.map((i) => strip<Firmware>(i)).filter((f) => f.ready && !f.deletedAt);
  }

  async file(f: Pick<Firmware, 'id' | 'parts'>): Promise<Buffer> {
    const parts = await this.query({ KeyConditionExpression: 'PK = :p AND begins_with(SK, :s)', ExpressionAttributeValues: { ':p': `FW#${f.id}`, ':s': 'PART#' } });
    return Buffer.concat(parts.slice(0, f.parts).map((p) => Buffer.from(p.data as Uint8Array)));
  }

  /** Marks a version as pushed. False if it was deleted at that moment. */
  async markPushed(id: string, at: string): Promise<boolean> {
    return this.change(`FW#${id}`, 'META', 'SET pushedAt = if_not_exists(pushedAt, :a)', 'attribute_exists(PK) AND attribute_not_exists(deletedAt)', { ':a': at });
  }

  /** Deletes the file but keeps the version number used. False once it was pushed (OTA-13). */
  async deleteFirmware(f: Firmware, at: string): Promise<boolean> {
    if (!(await this.change(`FW#${f.id}`, 'META', 'SET deletedAt = :a', 'attribute_not_exists(pushedAt) AND attribute_not_exists(deletedAt)', { ':a': at }))) return false;
    await deleteKeys(this.db, this.T, Array.from({ length: f.parts }, (_, i) => ({ PK: `FW#${f.id}`, SK: `PART#${String(i).padStart(3, '0')}` })));
    return true;
  }

  private async change(PK: string, SK: string, UpdateExpression: string, ConditionExpression: string, values: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.doc.send(new UpdateCommand({ TableName: this.T, Key: { PK, SK }, UpdateExpression, ConditionExpression, ExpressionAttributeValues: values }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  // ------------------------------------------------------------ jobs

  async putJob(j: UpdateJob): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.T, Item: { PK: `UPD#${j.id}`, SK: 'META', GSI1PK: 'UPDATES', GSI1SK: `${j.createdAt}#${j.id}`, entity: 'update', ...j } }));
  }
  async job(id: string): Promise<UpdateJob | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.T, Key: { PK: `UPD#${id}`, SK: 'META' } }));
    return r.Item ? strip<UpdateJob>(r.Item) : null;
  }
  /** Newest first. */
  async jobs(limit = 50): Promise<UpdateJob[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.T, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'UPDATES' }, ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).map((i) => strip<UpdateJob>(i));
  }

  private item(d: UpdateDevice) {
    // Open ones are indexed together, so the worker finds them with one query.
    return { PK: `UPD#${d.jobId}`, SK: `DEV#${d.deviceId}`, ...(OPEN.has(d.stage) ? { GSI1PK: 'UPDOPEN', GSI1SK: `${d.jobId}#${d.deviceId}` } : {}), entity: 'update_device', ...d };
  }
  async putDevice(d: UpdateDevice): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.T, Item: this.item(d) }));
  }
  /** Saves `next` only if the stored one is still in `prev`'s stage and try, so two servers cannot both act. */
  async moveDevice(prev: UpdateDevice, next: UpdateDevice): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.T, Item: this.item(next), ConditionExpression: '#s = :s AND #t = :t',
        ExpressionAttributeNames: { '#s': 'stage', '#t': 'tries' }, ExpressionAttributeValues: { ':s': prev.stage, ':t': prev.tries },
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }
  async device(jobId: string, deviceId: string): Promise<UpdateDevice | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.T, Key: { PK: `UPD#${jobId}`, SK: `DEV#${deviceId}` }, ConsistentRead: true }));
    return r.Item ? strip<UpdateDevice>(r.Item) : null;
  }
  async devices(jobId: string): Promise<UpdateDevice[]> {
    return (await this.query({ KeyConditionExpression: 'PK = :p AND begins_with(SK, :s)', ExpressionAttributeValues: { ':p': `UPD#${jobId}`, ':s': 'DEV#' }, ConsistentRead: true })).map((i) => strip<UpdateDevice>(i));
  }
  async open(): Promise<UpdateDevice[]> {
    return (await this.query({ IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'UPDOPEN' } })).map((i) => strip<UpdateDevice>(i));
  }
}
