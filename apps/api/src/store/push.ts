import { createHash } from 'node:crypto';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { Db } from './db.ts';

/** One browser or installed app that a person allowed to receive notifications. */
export interface PushSubscriptionItem { userId: string; endpoint: string; p256dh: string; auth: string; createdAt: string; device?: string }

const key = (endpoint: string) => createHash('sha256').update(endpoint).digest('base64url').slice(0, 24);

export class PushRepo {
  constructor(private db: Db) {}

  async put(s: PushSubscriptionItem): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `PUSH#${s.userId}`, SK: key(s.endpoint), ...s } }));
  }
  async delete(userId: string, endpoint: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `PUSH#${userId}`, SK: key(endpoint) } }));
  }
  async forUser(userId: string): Promise<PushSubscriptionItem[]> {
    const r = await this.db.doc.send(new QueryCommand({ TableName: this.db.t.main, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `PUSH#${userId}` } }));
    return (r.Items ?? []).map(({ PK: _p, SK: _s, ...x }) => x as PushSubscriptionItem);
  }
}
