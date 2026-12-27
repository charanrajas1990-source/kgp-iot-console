import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { AlertKind, AlertRuleShape, EmailStatus, IntervalPlan, RetentionPlan, Role } from '@kgp/shared';
import { deleteKeys, isConditionFailed, type Db } from './db.ts';

export interface Alert {
  id: string;
  kind: AlertKind;
  deviceId: string;
  deviceName: string;
  siteId: string;
  typeKey: string;
  metric?: string;
  direction?: 'low' | 'high';
  limit?: number;
  value?: number;
  lastValue?: number;
  message?: string;
  /** Rule alerts: one per rule and device, so two rules on a device do not block each other. */
  stateKey?: string;
  openedAt: string;
  resolvedAt?: string;
  ackAt?: string;
  ackById?: string;
  ackByName?: string;
  ackNote?: string;
  email: EmailStatus;
}

/** Per device and kind: where an alert is in its life. */
export interface AlertState {
  /** First reading of the current breach (for the delay). */
  breachSince?: string;
  activeAlertId?: string;
  lastResolvedAt?: string;
}

export interface StoredRule extends AlertRuleShape {
  typeKey: string;
  deviceId?: string;
  updatedAt: string;
  updatedById: string;
  updatedByName: string;
}

export interface Settings {
  alertEmails: boolean;
  /** Everyone must set up the authenticator-app second step (scope USR-09). */
  requireTwoStep?: boolean;
  /** Printed on invoices (Phase 5). Missing until an Admin fills it in. */
  seller?: { name: string; address: string; phone: string; email: string };
  /** Reporting speeds per device type, where an Admin changed the starting values (scope 1.9). */
  typeIntervals?: Record<string, IntervalPlan>;
  alertRoles?: Role[];
  organisation?: { name: string; timeZone: string };
  /** When the logo was last set; the picture is its own item. */
  logoAt?: string;
  retention?: RetentionPlan;
  broker?: { host: string; port: number };
  updatedAt?: string;
  updatedByName?: string;
}

const strip = <T>(item: Record<string, unknown>): T => {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, GSI2PK: _e, GSI2SK: _f, ...rest } = item;
  return rest as T;
};

export class AlertRepo {
  constructor(private db: Db) {}

  // ---------- rules ----------
  async rules(): Promise<StoredRule[]> {
    const out: StoredRule[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'ALERTRULE' },
        ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      out.push(...(r.Items ?? []).map((i) => strip<StoredRule>(i)));
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }

  async putRule(rule: StoredRule): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.main, Item: { PK: 'ALERTRULE', SK: `${rule.typeKey}#${rule.deviceId ?? '*'}`, ...rule },
    }));
  }

  async deleteRule(typeKey: string, deviceId?: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: 'ALERTRULE', SK: `${typeKey}#${deviceId ?? '*'}` } }));
  }

  // ---------- state ----------
  async state(deviceId: string, kind: AlertKind): Promise<AlertState> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `DEV#${deviceId}`, SK: `ALERTSTATE#${kind}` } }));
    return r.Item ? strip<AlertState>(r.Item) : {};
  }

  async setBreachSince(deviceId: string, kind: AlertKind, since: string | null): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `DEV#${deviceId}`, SK: `ALERTSTATE#${kind}` },
      UpdateExpression: since ? 'SET breachSince = :s' : 'REMOVE breachSince',
      ...(since ? { ExpressionAttributeValues: { ':s': since } } : {}),
    }));
  }

  /** Opens an alert only if none is active for this device and kind. False if one already is. */
  async open(alert: Alert): Promise<boolean> {
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `DEV#${alert.deviceId}`, SK: `ALERTSTATE#${alert.stateKey ?? alert.kind}` },
        UpdateExpression: 'SET activeAlertId = :id',
        ConditionExpression: 'attribute_not_exists(activeAlertId)',
        ExpressionAttributeValues: { ':id': alert.id },
      }));
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: this.item(alert) }));
    return true;
  }

  async resolve(alert: Alert, at: string): Promise<Alert | null> {
    try {
      await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `DEV#${alert.deviceId}`, SK: `ALERTSTATE#${alert.stateKey ?? alert.kind}` },
        UpdateExpression: 'SET lastResolvedAt = :at REMOVE activeAlertId, breachSince',
        ConditionExpression: 'activeAlertId = :id',
        ExpressionAttributeValues: { ':id': alert.id, ':at': at },
      }));
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
    const r = await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `ALERT#${alert.id}`, SK: 'META' },
      UpdateExpression: 'SET resolvedAt = :at REMOVE GSI2PK, GSI2SK',
      ExpressionAttributeValues: { ':at': at }, ReturnValues: 'ALL_NEW',
    }));
    return strip<Alert>(r.Attributes!);
  }

  async setLastValue(id: string, value: number): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `ALERT#${id}`, SK: 'META' },
      UpdateExpression: 'SET lastValue = :v', ExpressionAttributeValues: { ':v': value },
    }));
  }

  async setEmail(id: string, email: EmailStatus): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `ALERT#${id}`, SK: 'META' },
      UpdateExpression: 'SET email = :e', ExpressionAttributeValues: { ':e': email },
    }));
  }

  /** Acknowledges once. Null if it was already acknowledged. */
  async acknowledge(id: string, by: { id: string; name: string }, note: string, at: string): Promise<Alert | null> {
    try {
      const r = await this.db.doc.send(new UpdateCommand({
        TableName: this.db.t.main, Key: { PK: `ALERT#${id}`, SK: 'META' },
        UpdateExpression: 'SET ackAt = :at, ackById = :uid, ackByName = :un, ackNote = :n',
        ConditionExpression: 'attribute_exists(PK) AND attribute_not_exists(ackAt)',
        ExpressionAttributeValues: { ':at': at, ':uid': by.id, ':un': by.name, ':n': note },
        ReturnValues: 'ALL_NEW',
      }));
      return strip<Alert>(r.Attributes!);
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
  }

  async get(id: string): Promise<Alert | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `ALERT#${id}`, SK: 'META' } }));
    return r.Item ? strip<Alert>(r.Item) : null;
  }

  /** A site's alerts, newest first, back to `since`. */
  async forSite(siteId: string, since: string, cap = 1000): Promise<Alert[]> {
    const out: Alert[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :p AND GSI1SK >= :s',
        ExpressionAttributeValues: { ':p': `ALERTS#${siteId}`, ':s': since },
        ScanIndexForward: false, ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      out.push(...(r.Items ?? []).map((i) => strip<Alert>(i)));
      start = r.LastEvaluatedKey;
    } while (start && out.length < cap);
    return out.slice(0, cap);
  }

  /** Every alert still active, any age (an alert can stay open for weeks). */
  async active(): Promise<Alert[]> {
    const out: Alert[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI2',
        KeyConditionExpression: 'GSI2PK = :p', ExpressionAttributeValues: { ':p': 'ALERTACTIVE' },
        ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      out.push(...(r.Items ?? []).map((i) => strip<Alert>(i)));
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }

  /** Data keeping: ended alerts of a site that started before `before`. Active ones always stay. */
  async deleteBefore(siteId: string, before: string): Promise<number> {
    let n = 0;
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p AND GSI1SK < :b',
        ExpressionAttributeValues: { ':p': `ALERTS#${siteId}`, ':b': before }, ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      const old = (r.Items ?? []).filter((i) => i.resolvedAt);
      await deleteKeys(this.db, this.db.t.main, old);
      n += old.length;
      start = r.LastEvaluatedKey;
    } while (start);
    return n;
  }

  private item(a: Alert) {
    return {
      PK: `ALERT#${a.id}`, SK: 'META', GSI1PK: `ALERTS#${a.siteId}`, GSI1SK: `${a.openedAt}#${a.id}`,
      ...(a.resolvedAt ? {} : { GSI2PK: 'ALERTACTIVE', GSI2SK: `${a.openedAt}#${a.id}` }),
      ...a,
    };
  }
}

export class SettingsRepo {
  constructor(private db: Db) {}

  async get(): Promise<Settings> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: 'SETTINGS', SK: 'MAIN' } }));
    return r.Item ? strip<Settings>(r.Item) : { alertEmails: true };
  }

  async putLogo(logo: { type: string; data: string }): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: 'SETTINGS', SK: 'LOGO', ...logo } }));
  }
  async logo(): Promise<{ type: string; data: string } | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: 'SETTINGS', SK: 'LOGO' } }));
    return r.Item ? { type: r.Item.type as string, data: r.Item.data as string } : null;
  }
  async deleteLogo(): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.main, Key: { PK: 'SETTINGS', SK: 'LOGO' } }));
  }

  /** True for the first server copy that asks for `job` on this day. */
  async claimDaily(job: string, day: string): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.main, Item: { PK: 'SETTINGS', SK: `JOB#${job}`, day },
        ConditionExpression: 'attribute_not_exists(PK) OR #d < :d', ExpressionAttributeNames: { '#d': 'day' }, ExpressionAttributeValues: { ':d': day },
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  async put(s: Settings): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.main, Item: { PK: 'SETTINGS', SK: 'MAIN', ...s } }));
  }
}
