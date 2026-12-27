import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { CommandAction, CommandMode, CommandStatus } from '@kgp/shared';
import { isConditionFailed, type Db } from './db.ts';

export interface Command {
  id: string;
  deviceId: string;
  deviceName: string;
  deviceSlug: string;
  siteId: string;
  action: CommandAction;
  actionLabel: string;
  mode: CommandMode;
  status: CommandStatus;
  reason: string;
  userId: string;
  userName: string;
  createdAt: string;
  /** Sent to the device as expiresAt; the reply must come before this. */
  deadline: string;
  repliedAt?: string;
  detail?: string;
  /** Set when several devices were rebooted together. */
  batchId?: string;
  /** Sent by a schedule or rule: the device stays in Auto, its mode does not change. */
  automatic?: boolean;
}

const OPEN: CommandStatus[] = ['sending', 'waiting'];

function strip(item: Record<string, unknown>): Command {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, GSI2PK: _e, GSI2SK: _f, ...rest } = item;
  return rest as unknown as Command;
}

/**
 * Commands live in the main table. While a command is open it is also in the GSI2 "pending" list,
 * ordered by deadline, so the sweeper can find the ones that ran out of time.
 *
 * A separate lock item per device makes "one command at a time" hold even when two people press a
 * button at the same moment: only one conditional write can win.
 */
export class CommandRepo {
  constructor(private db: Db) {}

  /** Takes the device's command lock until `until`. False if another command holds it. */
  async lock(deviceId: string, commandId: string, until: string, now: string): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main,
        Item: { PK: `DEV#${deviceId}`, SK: 'CMDLOCK', commandId, until },
        ConditionExpression: 'attribute_not_exists(PK) OR #u < :now',
        ExpressionAttributeNames: { '#u': 'until' },
        ExpressionAttributeValues: { ':now': now },
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  /** Releases the lock only if this command still holds it. */
  async unlock(deviceId: string, commandId: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({
      TableName: this.db.t.main, Key: { PK: `DEV#${deviceId}`, SK: 'CMDLOCK' },
      ConditionExpression: 'commandId = :c', ExpressionAttributeValues: { ':c': commandId },
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
  }

  async put(c: Command): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.main,
      Item: {
        PK: `CMD#${c.id}`, SK: 'META', GSI1PK: `DEVCMD#${c.deviceId}`, GSI1SK: c.createdAt,
        ...(OPEN.includes(c.status) ? { GSI2PK: 'CMDPENDING', GSI2SK: `${c.deadline}#${c.id}` } : {}),
        ...c,
      },
      ConditionExpression: 'attribute_not_exists(PK)',
    }));
  }

  async get(id: string): Promise<Command | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `CMD#${id}`, SK: 'META' } }));
    return r.Item ? strip(r.Item) : null;
  }

  /**
   * Moves a command from one status to another, only if it is still in one of `from`. Returns the
   * updated command, or null if something else changed it first (a reply and the sweeper racing).
   */
  async transition(id: string, from: CommandStatus[], to: CommandStatus, extra: { repliedAt?: string; detail?: string } = {}): Promise<Command | null> {
    const names: Record<string, string> = { '#s': 'status' };
    const values: Record<string, unknown> = { ':to': to };
    from.forEach((f, i) => { values[`:f${i}`] = f; });
    const sets = ['#s = :to'];
    if (extra.repliedAt) { sets.push('repliedAt = :r'); values[':r'] = extra.repliedAt; }
    if (extra.detail) { sets.push('detail = :d'); values[':d'] = extra.detail; }
    const remove = OPEN.includes(to) ? '' : ' REMOVE GSI2PK, GSI2SK';
    try {
      const r = await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `CMD#${id}`, SK: 'META' },
        UpdateExpression: `SET ${sets.join(', ')}${remove}`,
        ConditionExpression: `#s IN (${from.map((_, i) => `:f${i}`).join(', ')})`,
        ExpressionAttributeNames: names, ExpressionAttributeValues: values, ReturnValues: 'ALL_NEW',
      }));
      return r.Attributes ? strip(r.Attributes) : null;
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
  }

  /** Newest first. */
  async forDevice(deviceId: string, limit = 20): Promise<Command[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.main, IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': `DEVCMD#${deviceId}` },
      ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).map(strip);
  }

  /** Every command to a device in [from, to), for reports. Newest first. */
  async rangeForDevice(deviceId: string, from: string, to: string, cap = 20_000): Promise<Command[]> {
    const out: Command[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :p AND GSI1SK BETWEEN :a AND :b', ExpressionAttributeValues: { ':p': `DEVCMD#${deviceId}`, ':a': from, ':b': to },
        ScanIndexForward: false, ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      out.push(...(r.Items ?? []).map(strip).filter((c) => c.createdAt < to));
      start = r.LastEvaluatedKey;
    } while (start && out.length < cap);
    return out;
  }

  /** Open commands whose deadline has passed. */
  async overdue(now: string, limit = 100): Promise<Command[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.main, IndexName: 'GSI2',
      KeyConditionExpression: 'GSI2PK = :p AND GSI2SK < :now',
      ExpressionAttributeValues: { ':p': 'CMDPENDING', ':now': now },
      Limit: limit,
    }));
    return (r.Items ?? []).map(strip);
  }
}
