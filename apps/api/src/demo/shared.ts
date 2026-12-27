/**
 * Demo only: the state of the simulated devices, kept in the demo's own ephemeral table
 * (kgp-console-demo-ephemeral), so that copies of the demo on one database agree.
 */
import { randomBytes } from 'node:crypto';
import { DeleteCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { isConditionFailed, type Db } from '../store/db.ts';
import { Leases } from '../store/leases.ts';

const rid = () => randomBytes(6).toString('base64url');
const ttlAt = (ms: number) => Math.floor(ms / 1000);

export class DemoState extends Leases {
  constructor(db: Db, clock: () => Date) { super(db, clock, 'DEMO#LEASE'); }

  /** Whether each simulated device's output is on, as last set by a command. Unset: the sample value. */
  async outputs(): Promise<Map<string, boolean>> {
    const r = await this.db.doc.send(new QueryCommand({ TableName: this.table, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'DEMO#OUT' } }));
    return new Map((r.Items ?? []).map((i) => [i.SK as string, i.on as boolean]));
  }

  async setOutput(slug: string, on: boolean): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.table, Item: { PK: 'DEMO#OUT', SK: slug, on, ttl: ttlAt(this.clock().getTime() + 7 * 86400_000) } }));
  }

  /** The version a simulated device runs after an update, from the moment it has "restarted". */
  async firmware(now: number): Promise<Map<string, string>> {
    const r = await this.db.doc.send(new QueryCommand({ TableName: this.table, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'DEMO#FW' } }));
    return new Map((r.Items ?? []).filter((i) => Number(i.from) <= now).map((i) => [i.SK as string, i.version as string]));
  }
  async setFirmware(slug: string, version: string, from: number): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.table, Item: { PK: 'DEMO#FW', SK: slug, version, from, ttl: ttlAt(from + 365 * 86400_000) } }));
  }

  /** A device's answer to a command, delivered by whichever copy handles a request after `dueMs`. */
  async queueReply(dueMs: number, topic: string, payload: string): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.table, Item: { PK: 'DEMO#REPLY', SK: `${new Date(dueMs).toISOString()}#${rid()}`, topic, payload, ttl: ttlAt(dueMs + 3600_000) } }));
  }

  /** Replies that are due, each claimed by exactly one copy (the one whose delete succeeds). */
  async takeDueReplies(): Promise<{ topic: string; payload: string }[]> {
    const now = this.clock().toISOString();
    const r = await this.db.doc.send(new QueryCommand({ TableName: this.table, KeyConditionExpression: 'PK = :p AND SK <= :n', ExpressionAttributeValues: { ':p': 'DEMO#REPLY', ':n': `${now}#~` } }));
    const out: { topic: string; payload: string }[] = [];
    for (const i of r.Items ?? []) {
      try {
        await this.db.doc.send(new DeleteCommand({ TableName: this.table, Key: { PK: i.PK, SK: i.SK }, ConditionExpression: 'attribute_exists(PK)' }));
        out.push({ topic: i.topic as string, payload: i.payload as string });
      } catch (err) {
        if (!isConditionFailed(err)) throw err;
      }
    }
    return out;
  }

  /** True for the one copy that gets to send this device's message for this time slot. */
  async claimSlot(slug: string, slotMs: number): Promise<boolean> {
    return this.claim({ PK: 'DEMO#SLOT', SK: `${slug}#${slotMs}`, ttl: ttlAt(slotMs + 3600_000) }, 'attribute_not_exists(PK)');
  }
}
