import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { istMonthKey, type Role } from '@kgp/shared';
import type { Db } from './db.ts';
import { requestAddress } from './request-address.ts';

export interface AuditEntry {
  id: string;
  at: string;
  userId?: string;
  userName?: string;
  deviceId?: string;
  deviceName?: string;
  action: string;
  reason?: string;
  result: 'ok' | 'denied' | 'failed';
  detail?: string;
  ip?: string;
  /** The user's role at that moment. */
  role?: Role;
}

/**
 * Append-only. There is no update or delete method here, and in AWS the API role is granted only
 * PutItem and Query on this table.
 */
export class AuditRepo {
  constructor(private db: Db, private userOf?: (id: string) => Promise<{ role: Role } | null>) {}

  async append(entry: AuditEntry): Promise<void> {
    const ip = entry.ip ?? requestAddress.getStore();
    const role = entry.role ?? (entry.userId ? (await this.userOf?.(entry.userId).catch(() => null))?.role : undefined);
    const e: AuditEntry = { ...entry, ...(ip ? { ip } : {}), ...(role ? { role } : {}) };
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.audit,
      Item: {
        PK: `AUDIT#${istMonthKey(new Date(e.at))}`, SK: `${e.at}#${e.id}`,
        ...(e.userId ? { GSI1PK: `USER#${e.userId}`, GSI1SK: e.at } : {}),
        ...(e.deviceId ? { GSI2PK: `DEV#${e.deviceId}`, GSI2SK: e.at } : {}),
        ...e,
      },
      ConditionExpression: 'attribute_not_exists(PK)',
    }));
  }

  /** One IST month, newest first, read in pages up to `cap` entries. */
  async month(monthKey: string, cap = 5000): Promise<{ entries: AuditEntry[]; truncated: boolean }> {
    const entries: AuditEntry[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.audit, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `AUDIT#${monthKey}` },
        ScanIndexForward: false, Limit: Math.min(1000, cap - entries.length), ExclusiveStartKey,
      }));
      (r.Items ?? []).forEach((i) => entries.push(cleanAudit(i)));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey && entries.length < cap);
    return { entries, truncated: Boolean(ExclusiveStartKey) };
  }
}

function cleanAudit(i: Record<string, unknown>): AuditEntry {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, GSI2PK: _e, GSI2SK: _f, ...rest } = i;
  return rest as unknown as AuditEntry;
}

export interface DiscoveredDevice {
  slug: string;
  firstSeenAt: string;
  lastSeenAt: string;
  messageCount: number;
  lastBody: string;
  status: 'new' | 'ignored';
}

/** Messages from topics that match no registered device. An Admin adds or ignores them (Phase 2 screen). */
export class DiscoveredRepo {
  constructor(private db: Db) {}

  async record(slug: string, at: string, body: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: 'DISC', SK: slug },
      UpdateExpression: 'SET slug = :s, firstSeenAt = if_not_exists(firstSeenAt, :at), lastSeenAt = :at, lastBody = :b, #st = if_not_exists(#st, :new) ADD messageCount :one',
      ExpressionAttributeNames: { '#st': 'status' },
      ExpressionAttributeValues: { ':s': slug, ':at': at, ':b': body.slice(0, 2048), ':new': 'new', ':one': 1 },
    }));
  }

  async list(): Promise<DiscoveredDevice[]> {
    const out: DiscoveredDevice[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'DISC' }, ExclusiveStartKey,
      }));
      (r.Items ?? []).forEach((i) => { const { PK: _a, SK: _b, ...d } = i; out.push(d as DiscoveredDevice); });
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  async get(slug: string): Promise<DiscoveredDevice | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: 'DISC', SK: slug } }));
    if (!r.Item) return null;
    const { PK: _a, SK: _b, ...d } = r.Item;
    return d as DiscoveredDevice;
  }

  async setStatus(slug: string, status: 'new' | 'ignored'): Promise<boolean> {
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: 'DISC', SK: slug }, UpdateExpression: 'SET #st = :s',
        ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeNames: { '#st': 'status' }, ExpressionAttributeValues: { ':s': status },
      }));
      return true;
    } catch (err) {
      if ((err as { name?: string }).name === 'ConditionalCheckFailedException') return false;
      throw err;
    }
  }

  /** Called when a device is registered on this topic. */
  async remove(slug: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: 'DISC', SK: slug } }));
  }
}
