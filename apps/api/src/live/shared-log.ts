/**
 * Live updates for hosts where many copies of the server run at once and none can hold a WebSocket open
 * (Vercel): the copies share them through the database.
 */
import { randomBytes } from 'node:crypto';
import { PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import type { AlertDto, CommandDto, LiveEvent } from '@kgp/shared';
import type { Db } from '../store/db.ts';
import { reaches, type LiveHubLike, type LiveReading } from './push.ts';

const rid = () => randomBytes(6).toString('base64url');
const ttlAt = (ms: number) => Math.floor(ms / 1000);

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
      Item: { PK: 'LIVE#LOG', SK: `${new Date(now).toISOString()}#${rid()}`, siteId, ev: JSON.stringify(ev), ttl: ttlAt(now + 600_000) },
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
        ExpressionAttributeValues: { ':p': 'LIVE#LOG', ':c': from }, ...(start ? { ExclusiveStartKey: start } : {}),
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
