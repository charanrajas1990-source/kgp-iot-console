/**
 * Schedules, scheduled reboots and automation rules (scope 1.7, 1.8, 1.10), in the main table.
 * Each kind is listed from GSI1 with one query; rule runs are kept under the rule.
 */
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { RuleAction, ScheduleShape } from '@kgp/shared';
import { isConditionFailed, type Db } from './db.ts';

export interface Schedule extends ScheduleShape {
  id: string;
  /** Set when a Vendor made it: it then only ever reaches that company's devices. */
  vendor?: string;
  createdAt: string;
  createdById: string;
  updatedAt: string;
  updatedById: string;
  updatedByName: string;
}

export interface ScheduledReboot {
  id: string;
  /** One device, or every device matching the filters when it runs. */
  deviceId?: string;
  siteId?: string;
  typeKey?: string;
  vendor?: string;
  at: string;
  reason: string;
  status: 'pending' | 'done' | 'cancelled';
  createdAt: string;
  createdById: string;
  createdByName: string;
  doneAt?: string;
  result?: string;
  cancelledByName?: string;
}

export type RuleOp = '<' | '<=' | '>' | '>=' | '=' | '!=';

export interface AutoRule {
  id: string;
  name: string;
  enabled: boolean;
  /** The device whose reading is watched. */
  deviceId: string;
  metric: string;
  op: RuleOp;
  value: number | string;
  /** The condition must hold this long before the rule runs. */
  forSec: number;
  action: RuleAction;
  /** Waiting time between two runs, so devices do not switch again and again. */
  cooldownSec: number;
  vendor?: string;
  createdAt: string;
  updatedAt: string;
  updatedById: string;
  updatedByName: string;
  lastRunAt?: string;
  /** When the condition started holding (cleared when it stops). */
  holdingSince?: string;
  /** The spell (holdingSince) the rule last ran for: once per spell. */
  firedFor?: string;
  /** The alert this rule has open, ended when the condition stops. */
  activeAlertId?: string;
}

export interface FollowUp {
  ruleId: string;
  at: string;
  deviceId: string;
  command: 'on' | 'off';
}

export interface RuleRun {
  ruleId: string;
  at: string;
  value: number | string;
  result: 'ok' | 'skipped' | 'failed';
  detail: string;
}

const strip = <T>(i: Record<string, unknown>): T => {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, entity: _e, ...rest } = i;
  return rest as T;
};

async function queryAll(db: Db, pk: string, opts: { index?: boolean; prefix?: string; limit?: number; newestFirst?: boolean } = {}): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await db.doc.send(new QueryCommand({
      TableName: db.t.main, ...(opts.index ? { IndexName: 'GSI1' } : {}),
      KeyConditionExpression: opts.index
        ? (opts.prefix ? 'GSI1PK = :p AND begins_with(GSI1SK, :s)' : 'GSI1PK = :p')
        : (opts.prefix ? 'PK = :p AND begins_with(SK, :s)' : 'PK = :p'),
      ExpressionAttributeValues: { ':p': pk, ...(opts.prefix ? { ':s': opts.prefix } : {}) },
      ExclusiveStartKey, ...(opts.limit ? { Limit: opts.limit } : {}), ...(opts.newestFirst ? { ScanIndexForward: false } : {}),
    }));
    out.push(...(r.Items ?? []));
    ExclusiveStartKey = opts.limit && out.length >= opts.limit ? undefined : r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return out;
}

export class ScheduleRepo {
  constructor(private db: Db) {}

  async put(s: Schedule): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `SCHED#${s.id}`, SK: 'META', GSI1PK: 'SCHEDULES', GSI1SK: s.id, entity: 'schedule', ...s } }));
  }

  async get(id: string): Promise<Schedule | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `SCHED#${id}`, SK: 'META' } }));
    return r.Item ? strip<Schedule>(r.Item) : null;
  }

  async list(): Promise<Schedule[]> {
    return (await queryAll(this.db, 'SCHEDULES', { index: true })).map((i) => strip<Schedule>(i));
  }

  async delete(id: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `SCHED#${id}`, SK: 'META' } }));
  }

  /**
   * Claims one switching moment of one schedule, so two copies of the server never both act on it.
   * Returns false when it was already handled.
   */
  async claimEvent(scheduleId: string, key: string): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        // Kept for three days, then removed by the table's expiry.
        TableName: this.db.t.ephemeral, Item: { PK: `SCHEDDONE#${scheduleId}#${key}`, SK: 'DONE', ttl: Math.floor(Date.now() / 1000) + 3 * 86_400 },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  /** Gives a claim back, so the next tick tries again (the device was busy with another command). */
  async releaseEvent(scheduleId: string, key: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.ephemeral, Key: { PK: `SCHEDDONE#${scheduleId}#${key}`, SK: 'DONE' } }));
  }
}

export class RebootScheduleRepo {
  constructor(private db: Db) {}

  async put(r: ScheduledReboot): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `REBOOTAT#${r.id}`, SK: 'META', GSI1PK: 'REBOOTS', GSI1SK: `${r.at}#${r.id}`, entity: 'reboot', ...r } }));
  }

  async get(id: string): Promise<ScheduledReboot | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `REBOOTAT#${id}`, SK: 'META' } }));
    return r.Item ? strip<ScheduledReboot>(r.Item) : null;
  }

  async list(): Promise<ScheduledReboot[]> {
    return (await queryAll(this.db, 'REBOOTS', { index: true })).map((i) => strip<ScheduledReboot>(i));
  }

  /** Moves a pending reboot to done or cancelled; false when it was no longer pending. */
  async finish(id: string, status: 'done' | 'cancelled', extra: { at: string; result?: string; byName?: string }): Promise<boolean> {
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `REBOOTAT#${id}`, SK: 'META' },
        UpdateExpression: `SET #s = :s, ${status === 'done' ? 'doneAt = :at, #r = :r' : 'doneAt = :at, cancelledByName = :b'}`,
        ConditionExpression: '#s = :pending',
        ExpressionAttributeNames: { '#s': 'status', ...(status === 'done' ? { '#r': 'result' } : {}) },
        ExpressionAttributeValues: { ':s': status, ':at': extra.at, ':pending': 'pending', ...(status === 'done' ? { ':r': extra.result ?? '' } : { ':b': extra.byName ?? '' }) },
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }
}

export class AutoRuleRepo {
  constructor(private db: Db) {}

  async put(r: AutoRule): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `AUTORULE#${r.id}`, SK: 'META', GSI1PK: 'AUTORULES', GSI1SK: `${r.deviceId}#${r.id}`, entity: 'autorule', ...r } }));
  }

  async get(id: string): Promise<AutoRule | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `AUTORULE#${id}`, SK: 'META' } }));
    return r.Item ? strip<AutoRule>(r.Item) : null;
  }

  async list(): Promise<AutoRule[]> {
    return (await queryAll(this.db, 'AUTORULES', { index: true })).map((i) => strip<AutoRule>(i));
  }

  /** The rules watching one device: one index query, on every reading of that device. */
  async forDevice(deviceId: string): Promise<AutoRule[]> {
    return (await queryAll(this.db, 'AUTORULES', { index: true, prefix: `${deviceId}#` })).map((i) => strip<AutoRule>(i));
  }

  async delete(id: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `AUTORULE#${id}`, SK: 'META' } }));
  }

  async setHolding(id: string, since: string | null): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `AUTORULE#${id}`, SK: 'META' }, ConditionExpression: 'attribute_exists(PK)',
      UpdateExpression: since ? 'SET holdingSince = :s' : 'REMOVE holdingSince', ...(since ? { ExpressionAttributeValues: { ':s': since } } : {}),
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
  }

  /**
   * Marks a run for this spell of the condition, only if the waiting time has passed since the last
   * run and it has not run for this spell yet. False when it should not run (or another copy ran it).
   */
  async claimRun(id: string, at: string, notBefore: string, spell: string): Promise<boolean> {
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `AUTORULE#${id}`, SK: 'META' },
        UpdateExpression: 'SET lastRunAt = :at, firedFor = :sp',
        ConditionExpression: 'attribute_exists(PK) AND (attribute_not_exists(lastRunAt) OR lastRunAt <= :nb) AND (attribute_not_exists(firedFor) OR firedFor <> :sp)',
        ExpressionAttributeValues: { ':at': at, ':nb': notBefore, ':sp': spell },
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async setAlert(id: string, alertId: string | null): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `AUTORULE#${id}`, SK: 'META' }, ConditionExpression: 'attribute_exists(PK)',
      UpdateExpression: alertId ? 'SET activeAlertId = :a' : 'REMOVE activeAlertId', ...(alertId ? { ExpressionAttributeValues: { ':a': alertId } } : {}),
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
  }

  async addRun(run: RuleRun): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `AUTORULE#${run.ruleId}`, SK: `RUN#${run.at}`, entity: 'rulerun', ...run } }));
  }

  /** "Close the valve after N minutes": a command the rule still owes. */
  async addFollowUp(f: FollowUp): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: `AUTORULE#${f.ruleId}`, SK: `FOLLOW#${f.at}`, GSI1PK: 'FOLLOWUPS', GSI1SK: `${f.at}#${f.ruleId}`, entity: 'followup', ...f } }));
  }

  async dueFollowUps(now: string): Promise<FollowUp[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p AND GSI1SK <= :n',
      ExpressionAttributeValues: { ':p': 'FOLLOWUPS', ':n': `${now}#~` },
    }));
    return (r.Items ?? []).map((i) => strip<FollowUp>(i));
  }

  /** Removes a follow-up; false when another copy of the server took it first. */
  async takeFollowUp(f: FollowUp): Promise<boolean> {
    try {
      await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: `AUTORULE#${f.ruleId}`, SK: `FOLLOW#${f.at}` }, ConditionExpression: 'attribute_exists(PK)' }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async runs(id: string, limit = 50): Promise<RuleRun[]> {
    return (await queryAll(this.db, `AUTORULE#${id}`, { prefix: 'RUN#', limit, newestFirst: true })).map((i) => strip<RuleRun>(i));
  }
}
