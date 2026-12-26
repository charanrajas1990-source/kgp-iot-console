import { BatchWriteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { isConditionFailed, type Db } from './db.ts';

export interface TelemetryRow {
  deviceId: string;
  at: string;
  receivedAt: string;
  deviceTime?: string;
  values: Record<string, number | string>;
}

export interface MetricSummary {
  count: number;
  sum: number;
  min: number;
  max: number;
  first: number;
  last: number;
  firstAt: string;
  lastAt: string;
  /**
   * For counters and meter registers (Phase 5). Steps between readings in time order, including
   * across bucket edges when buckets are merged. Missing on summaries made before Phase 5.
   */
  rise?: number;
  /** Number of times the value went down. */
  drops?: number;
  /** Drops that went to nearly zero (a session or day ended), as opposed to a fall to some other value. */
  zeroDrops?: number;
}

export interface SummaryItem {
  deviceId: string;
  bucket: string;
  messageCount: number;
  metrics: Record<string, MetricSummary>;
  updatedAt: string;
}

export class TelemetryRepo {
  constructor(private db: Db, private retentionDays: number) {}

  private ttl(from: Date): number {
    return Math.floor(from.getTime() / 1000) + this.retentionDays * 86400;
  }

  /** Returns false if this exact message was already stored (duplicate delivery). */
  async markIfNew(deviceId: string, key: string, now: Date): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.telemetry,
        Item: { PK: deviceId, SK: `DUP#${key}`, ttl: Math.floor(now.getTime() / 1000) + 86400 },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async put(row: TelemetryRow, rid: string): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.telemetry,
      Item: { PK: row.deviceId, SK: `T#${row.at}#${rid}`, ...row, ttl: this.ttl(new Date(row.receivedAt)) },
    }));
  }

  /** Raw readings in [from, to). Optionally only one metric, to keep responses small. */
  async range(deviceId: string, from: string, to: string, metric?: string): Promise<TelemetryRow[]> {
    const out: TelemetryRow[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.telemetry,
        KeyConditionExpression: 'PK = :d AND SK BETWEEN :a AND :b',
        ExpressionAttributeValues: { ':d': deviceId, ':a': `T#${from}`, ':b': `T#${to}` },
        ...(metric
          ? { ProjectionExpression: '#at, #v.#m', ExpressionAttributeNames: { '#at': 'at', '#v': 'values', '#m': metric } }
          : {}),
        ExclusiveStartKey,
      }));
      for (const i of r.Items ?? []) {
        if ((i.at as string) >= to) continue;
        out.push({ deviceId, at: i.at as string, receivedAt: (i.receivedAt as string) ?? (i.at as string), values: (i.values as TelemetryRow['values']) ?? {} });
      }
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
}

export class SummaryRepo {
  constructor(private db: Db) {}

  async put(kind: 'H' | 'D', item: SummaryItem): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.summaries,
      Item: { PK: `${item.deviceId}#${kind}`, SK: item.bucket, ...item },
    }));
  }

  /** Many summaries at once, 25 per request (used to write simulated history quickly). */
  async putMany(entries: { kind: 'H' | 'D'; item: SummaryItem }[]): Promise<void> {
    for (let i = 0; i < entries.length; i += 25) {
      let items: Record<string, unknown>[] | undefined = entries.slice(i, i + 25).map(({ kind, item }) => ({ PutRequest: { Item: { PK: `${item.deviceId}#${kind}`, SK: item.bucket, ...item } } }));
      for (let attempt = 0; items?.length; attempt++) {
        if (attempt > 8) throw new Error('Could not write summaries: the database kept refusing them');
        const r = await this.db.doc.send(new BatchWriteCommand({ RequestItems: { [this.db.t.summaries]: items as never } }));
        items = r.UnprocessedItems?.[this.db.t.summaries] as Record<string, unknown>[] | undefined;
        if (items?.length) await new Promise((ok) => setTimeout(ok, 50 * 2 ** attempt));
      }
    }
  }

  async get(kind: 'H' | 'D', deviceId: string, bucket: string): Promise<SummaryItem | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.summaries, Key: { PK: `${deviceId}#${kind}`, SK: bucket } }));
    return (r.Item as SummaryItem | undefined) ?? null;
  }

  /** Buckets with fromBucket <= bucket <= toBucket. */
  async range(kind: 'H' | 'D', deviceId: string, fromBucket: string, toBucket: string): Promise<SummaryItem[]> {
    const out: SummaryItem[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.summaries,
        KeyConditionExpression: 'PK = :p AND SK BETWEEN :a AND :b',
        ExpressionAttributeValues: { ':p': `${deviceId}#${kind}`, ':a': fromBucket, ':b': toBucket },
        ExclusiveStartKey,
      }));
      (r.Items ?? []).forEach((i) => out.push(i as SummaryItem));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }
}
