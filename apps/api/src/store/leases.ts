import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { isConditionFailed, type Db } from './db.ts';

const ttlAt = (ms: number) => Math.floor(ms / 1000);

/** Timed jobs when several copies of the server share one database: only one copy runs a job in each period. */
export class Leases {
  constructor(protected db: Db, protected clock: () => Date, private pk = 'LEASE') {}
  protected get table() { return this.db.t.ephemeral; }

  /** True for the one copy that runs this job in this period. */
  async lease(name: string, ms: number): Promise<boolean> {
    const now = this.clock().getTime();
    return this.claim({ PK: this.pk, SK: name, until: now + ms, ttl: ttlAt(now + ms + 3600_000) }, 'attribute_not_exists(PK) OR #u < :now', { '#u': 'until' }, { ':now': now });
  }

  protected async claim(Item: Record<string, unknown>, ConditionExpression: string, names?: Record<string, string>, values?: Record<string, unknown>): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({ TableName: this.table, Item, ConditionExpression, ...(names ? { ExpressionAttributeNames: names } : {}), ...(values ? { ExpressionAttributeValues: values } : {}) }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }
}
