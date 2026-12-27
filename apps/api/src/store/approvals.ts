/** Approval requests (scope 8), in the main table. Never deleted. */
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { ApprovalKind, ApprovalStatus } from '@kgp/shared';
import { isConditionFailed, type Db } from './db.ts';

export interface Approval {
  id: string;
  kind: ApprovalKind;
  status: ApprovalStatus;
  title: string;
  details: { label: string; value: string }[];
  /** What to run, as JSON. Never holds a password. */
  work: string;
  /** Locations it touches: an approver must reach all of them. `*` when it is not about locations. */
  siteIds: string[] | '*';
  reason: string;
  requestedById: string;
  requestedByName: string;
  requestedAt: string;
  expiresAt: string;
  decidedById?: string;
  decidedByName?: string;
  decidedAt?: string;
  decisionNote?: string;
  outcome?: 'done' | 'failed';
  outcomeText?: string;
  outcomeId?: string;
  /** Set when the requester has seen the decision. */
  seenAt?: string;
}
const strip = (i: Record<string, unknown>): Approval => {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, entity: _e, ...rest } = i;
  return rest as unknown as Approval;
};

export class ApprovalRepo {
  constructor(private db: Db) {}

  async put(a: Approval): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.main, Item: { PK: `APR#${a.id}`, SK: 'META', GSI1PK: `APPROVALS#${a.status}`, GSI1SK: `${a.requestedAt}#${a.id}`, entity: 'approval', ...a },
      ConditionExpression: 'attribute_not_exists(PK)',
    }));
  }
  async get(id: string): Promise<Approval | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `APR#${id}`, SK: 'META' }, ConsistentRead: true }));
    return r.Item ? strip(r.Item) : null;
  }
  /** Newest first. */
  async list(status: ApprovalStatus, limit = 100): Promise<Approval[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': `APPROVALS#${status}` }, ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).map(strip);
  }
  /** Decides a pending request. Only the first decision succeeds, so the action can run only once. */
  async decide(id: string, status: Exclude<ApprovalStatus, 'pending'>, by: { id?: string; name?: string; at: string; note?: string }): Promise<Approval | null> {
    try {
      const r = await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `APR#${id}`, SK: 'META' }, ConditionExpression: '#s = :p',
        UpdateExpression: `SET #s = :s, GSI1PK = :g, decidedAt = :a${by.id ? ', decidedById = :i, decidedByName = :n' : ''}${by.note ? ', decisionNote = :o' : ''}`,
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':p': 'pending', ':s': status, ':g': `APPROVALS#${status}`, ':a': by.at, ...(by.id ? { ':i': by.id, ':n': by.name } : {}), ...(by.note ? { ':o': by.note } : {}) },
        ReturnValues: 'ALL_NEW',
      }));
      return strip(r.Attributes!);
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
  }
  async setOutcome(id: string, outcome: 'done' | 'failed', text: string, refId?: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `APR#${id}`, SK: 'META' }, UpdateExpression: `SET outcome = :o, outcomeText = :t${refId ? ', outcomeId = :i' : ''}`,
      ExpressionAttributeValues: { ':o': outcome, ':t': text, ...(refId ? { ':i': refId } : {}) },
    }));
  }
  async markSeen(id: string, at: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({ TableName: this.db.t.main, Key: { PK: `APR#${id}`, SK: 'META' }, UpdateExpression: 'SET seenAt = if_not_exists(seenAt, :a)', ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeValues: { ':a': at } }));
  }
}
