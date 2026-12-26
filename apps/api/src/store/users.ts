import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { Role } from '@kgp/shared';
import { isConditionFailed, type Db } from './db.ts';

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  siteIds: string[] | '*';
  /** Single devices assigned outside the user's locations. */
  deviceIds?: string[];
  /** Vendor company, for Vendors and the Workers under them. */
  vendor?: string;
  phone?: string;
  /** Who created this user (a Vendor sees the users it created and its company's users). */
  createdBy?: string;
  lastSignInAt?: string;
  /** Authenticator-app secret (base32), present once the second step is set up. */
  totpSecret?: string;
  passwordHash: string;
  mustChangePassword: boolean;
  createdAt: string;
  passwordChangedAt?: string;
  disabledAt?: string;
  /** Alert emails for their sites; unset means yes for Admins and Operators. */
  alertEmails?: boolean;
}

export class EmailTakenError extends Error {
  constructor() {
    super('A user with this email already exists.');
  }
}

export class LastAdminError extends Error {
  constructor() {
    super('This is the last active Admin. Make another user an Admin first.');
  }
}

function strip(item: Record<string, unknown>): User {
  const { PK: _a, SK: _b, GSI1PK: _c, GSI1SK: _d, entity: _e, ...u } = item;
  return u as unknown as User;
}

const normEmail = (e: string) => e.trim().toLowerCase();

export class UserRepo {
  constructor(private db: Db) {}

  /** Creates a user. Active Admins are counted, so the last one can never be removed. */
  async create(user: User): Promise<void> {
    const t = this.db.t.main;
    const countsAsAdmin = user.role === 'Admin' && !user.disabledAt;
    if (countsAsAdmin) await this.activeAdmins(); // make sure the counter exists before this user does
    const email = normEmail(user.email);
    await this.db.doc.send(new PutCommand({
      TableName: t, Item: { PK: `EMAIL#${email}`, SK: 'EMAIL', userId: user.id }, ConditionExpression: 'attribute_not_exists(PK)',
    })).catch((err) => {
      if (isConditionFailed(err)) throw new EmailTakenError();
      throw err;
    });
    try {
      await this.db.doc.send(new PutCommand({
        TableName: t,
        Item: { PK: `USER#${user.id}`, SK: 'META', GSI1PK: 'USERS', GSI1SK: user.name.toLowerCase(), entity: 'user', ...user, email },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
    } catch (err) {
      await this.db.doc.send(new DeleteCommand({ TableName: t, Key: { PK: `EMAIL#${email}`, SK: 'EMAIL' } }));
      throw err;
    }
    if (countsAsAdmin) await this.addAdmin();
  }

  async get(id: string): Promise<User | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `USER#${id}`, SK: 'META' } }));
    return r.Item ? strip(r.Item) : null;
  }

  /** Saves name, role, sites, alert emails and the disabled flag. Email and password are changed elsewhere. */
  async update(next: User): Promise<void> {
    const sets = ['#n = :n', '#r = :r', 'siteIds = :s', 'GSI1SK = :k', 'alertEmails = :ae', 'deviceIds = :dv'];
    const removes: string[] = [];
    if (next.disabledAt) sets.push('disabledAt = :d'); else removes.push('disabledAt');
    if (next.vendor) sets.push('vendor = :v'); else removes.push('vendor');
    if (next.phone) sets.push('phone = :ph'); else removes.push('phone');
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `USER#${next.id}`, SK: 'META' },
      UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#n': 'name', '#r': 'role' },
      ExpressionAttributeValues: {
        ':n': next.name, ':r': next.role, ':s': next.siteIds, ':k': next.name.toLowerCase(), ':ae': next.alertEmails ?? true,
        ':dv': next.deviceIds ?? [],
        ...(next.disabledAt ? { ':d': next.disabledAt } : {}), ...(next.vendor ? { ':v': next.vendor } : {}), ...(next.phone ? { ':ph': next.phone } : {}),
      },
    }));
  }

  // ---------- active Admin counter (enforces "never remove the last Admin" without transactions) ----------

  /** Number of active Admins. Counted once from the users list if the counter does not exist yet. */
  async activeAdmins(): Promise<number> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: 'COUNTER', SK: 'ADMINS' } }));
    if (r.Item) return Number(r.Item.n);
    const n = (await this.list()).filter((u) => u.role === 'Admin' && !u.disabledAt).length;
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.main, Item: { PK: 'COUNTER', SK: 'ADMINS', n }, ConditionExpression: 'attribute_not_exists(PK)',
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
    return this.activeAdmins();
  }

  async addAdmin(): Promise<void> {
    await this.activeAdmins();
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: 'COUNTER', SK: 'ADMINS' }, UpdateExpression: 'ADD n :one', ExpressionAttributeValues: { ':one': 1 },
    }));
  }

  /**
   * Takes one away from the active Admins, refusing when only one is left. The condition is checked
   * by the database, so two Admins removing each other at the same moment cannot both succeed.
   */
  async removeAdmin(): Promise<void> {
    await this.activeAdmins();
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: 'COUNTER', SK: 'ADMINS' },
      UpdateExpression: 'ADD n :minus', ConditionExpression: 'n > :one',
      ExpressionAttributeValues: { ':minus': -1, ':one': 1 },
    })).catch((err) => {
      if (isConditionFailed(err)) throw new LastAdminError();
      throw err;
    });
  }

  async getByEmail(email: string): Promise<User | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.main, Key: { PK: `EMAIL#${normEmail(email)}`, SK: 'EMAIL' } }));
    const id = r.Item?.userId as string | undefined;
    return id ? this.get(id) : null;
  }

  async list(): Promise<User[]> {
    const out: User[] = [];
    let ExclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'USERS' }, ExclusiveStartKey,
      }));
      (r.Items ?? []).forEach((i) => out.push(strip(i)));
      ExclusiveStartKey = r.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return out;
  }

  /** Records a successful sign-in, for the user list. */
  async touchSignIn(id: string, at: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `USER#${id}`, SK: 'META' }, UpdateExpression: 'SET lastSignInAt = :at',
      ConditionExpression: 'attribute_exists(PK)', ExpressionAttributeValues: { ':at': at },
    }));
  }

  /** Sets or removes the authenticator-app secret. */
  async setTotp(id: string, secret: string | null): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `USER#${id}`, SK: 'META' },
      UpdateExpression: secret ? 'SET totpSecret = :s' : 'REMOVE totpSecret',
      ConditionExpression: 'attribute_exists(PK)', ...(secret ? { ExpressionAttributeValues: { ':s': secret } } : {}),
    }));
  }

  async setPassword(id: string, passwordHash: string, mustChange: boolean, at: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.main, Key: { PK: `USER#${id}`, SK: 'META' },
      UpdateExpression: 'SET passwordHash = :h, mustChangePassword = :m, passwordChangedAt = :at',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeValues: { ':h': passwordHash, ':m': mustChange, ':at': at },
    }));
  }
}
