/**
 * Hosted demo only: state that every copy of the demo function must see the same way. Vercel runs
 * several copies at once, so nothing that matters may live only in memory. All of it is short-lived
 * rows in the demo's own ephemeral table (kgp-console-demo-ephemeral), with a TTL.
 */
import { randomBytes } from 'node:crypto';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { AlertDto, CommandDto, LiveEvent } from '@kgp/shared';
import { isConditionFailed, type Db } from '../store/db.ts';
import { reaches, type LiveHubLike, type LiveReading } from '../live/push.ts';

const rid = () => randomBytes(6).toString('base64url');
const ttlAt = (ms: number) => Math.floor(ms / 1000);

export class DemoState {
  constructor(private db: Db, private clock: () => Date) {}
  private get table() { return this.db.t.ephemeral; }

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

  /** Which password the demo accounts were last given, as a mark; undefined before the first fill. */
  async seedMark(): Promise<string | undefined> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.table, Key: { PK: 'DEMO#SEED', SK: 'MARK' } }));
    return r.Item?.mark as string | undefined;
  }
  async setSeedMark(mark: string): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.table, Item: { PK: 'DEMO#SEED', SK: 'MARK', mark } }));
  }

  /** True for the one copy that gets to send this device's message for this time slot. */
  async claimSlot(slug: string, slotMs: number): Promise<boolean> {
    return this.claim({ PK: 'DEMO#SLOT', SK: `${slug}#${slotMs}`, ttl: ttlAt(slotMs + 3600_000) }, 'attribute_not_exists(PK)');
  }

  /** True for the one copy that runs a timed job (offline check, roll-up) in this period. */
  async lease(name: string, ms: number): Promise<boolean> {
    const now = this.clock().getTime();
    return this.claim({ PK: 'DEMO#LEASE', SK: name, until: now + ms, ttl: ttlAt(now + ms + 3600_000) }, 'attribute_not_exists(PK) OR #u < :now', { '#u': 'until' }, { ':now': now });
  }

  private async claim(Item: Record<string, unknown>, ConditionExpression: string, names?: Record<string, string>, values?: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({ TableName: this.table, Item, ConditionExpression, ...(names ? { ExpressionAttributeNames: names } : {}), ...(values ? { ExpressionAttributeValues: values } : {}) }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }
}

/**
 * Live updates through the database: each reading, command change and alert is a row kept for 10
 * minutes; browsers ask for rows newer than their cursor (POST /api/live/poll). The site filter is the
 * same as everywhere: a person only receives rows for sites they may see.
 */
export class SharedLiveLog implements LiveHubLike {
  private pending: Promise<unknown>[] = [];
  constructor(private db: Db, private clock: () => Date, private log: (m: string) => void = () => {}) {}

  reading(r: LiveReading): void {
    this.write(r.siteId, { type: 'readings', items: [{ deviceId: r.deviceId, at: r.receivedAt, values: r.values }] });
  }
  command(c: CommandDto): void { this.write(c.siteId, { type: 'command', command: c }); }
  alert(a: AlertDto): void { this.write(a.siteId, { type: 'alert', alert: a }); }
  /** Polling reads the person's sites from their session on every request, so there is nothing to close. */
  closeUser(): void {}

  private write(siteId: string, ev: LiveEvent) {
    const now = this.clock().getTime();
    this.pending.push(this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: 'DEMO#LIVE', SK: `${new Date(now).toISOString()}#${rid()}`, siteId, ev: JSON.stringify(ev), ttl: ttlAt(now + 600_000) },
    })).catch((err: Error) => this.log(`live update not stored: ${err.message}`)));
  }

  /** Waits for rows still being written. Called before a request ends, so nothing is lost when the function sleeps. */
  async settle(): Promise<void> {
    while (this.pending.length) await Promise.all(this.pending.splice(0));
  }

  /**
   * Rows after `cursor`, for these sites. Copies write a moment apart, so the next cursor stays a few
   * seconds behind the newest row and rows may come twice; the browser treats repeats as no change.
   */
  async since(cursor: string | undefined, scope: { siteIds: string[] | '*'; deviceIds?: string[] }): Promise<{ cursor: string; events: LiveEvent[] }> {
    const now = this.clock().getTime();
    const floor = new Date(now - 60_000).toISOString();
    const from = cursor && cursor > floor ? cursor : undefined;
    const next = new Date(now - 4000).toISOString();
    if (!from) return { cursor: next, events: [] };
    const items: Record<string, unknown>[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p AND SK > :c',
        ExpressionAttributeValues: { ':p': 'DEMO#LIVE', ':c': from }, ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      items.push(...(r.Items ?? []));
      start = r.LastEvaluatedKey;
    } while (start && items.length < 2000);
    const latest = new Map<string, { deviceId: string; at: string; values: Record<string, number | string> }>();
    const others: LiveEvent[] = [];
    for (const i of items) {
      const ev = JSON.parse(i.ev as string) as LiveEvent;
      const site = i.siteId as string;
      if (ev.type === 'readings') for (const it of ev.items.filter((x) => reaches(scope, site, x.deviceId))) latest.set(it.deviceId, { ...it, values: { ...(latest.get(it.deviceId)?.values ?? {}), ...it.values } });
      else if (ev.type === 'command' ? reaches(scope, site, ev.command.deviceId) : ev.type === 'alert' ? reaches(scope, site, ev.alert.deviceId) : reaches(scope, site, '')) others.push(ev);
    }
    const events: LiveEvent[] = [...others];
    if (latest.size) events.unshift({ type: 'readings', items: [...latest.values()] });
    return { cursor: next > from ? next : from, events };
  }
}
