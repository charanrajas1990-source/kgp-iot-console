import { createHash, randomBytes } from 'node:crypto';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { isConditionFailed, type Db } from './db.ts';

export interface Session {
  tokenHash: string;
  userId: string;
  csrfToken: string;
  createdAt: string;
  lastUsedAt: string;
  expiresAt: string;
  ip?: string;
  userAgent?: string;
}

export interface MessageLogEntry {
  at: string;
  topic: string;
  /** Raw body, capped. */
  body: string;
  result: 'accepted' | 'partial' | 'rejected' | 'duplicate' | 'discovered' | 'older';
  reason?: string;
  deviceId?: string;
  unknownFields?: string[];
  rejectedFields?: { key: string; reason: string }[];
}

const epoch = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const MAX_LOG_BODY = 4096;

/** Short-lived items: sessions, WebSocket tickets, rate limits, message logs. Every item has a TTL. */
export interface WsConnection {
  connectionId: string;
  userId: string;
  /** Sites this connection may receive, fixed when it opened; '*' for all. */
  siteIds: string[] | '*';
  /** When set, only these devices (fixed when the connection opened). */
  deviceIds?: string[];
  connectedAt: string;
}

export class EphemeralRepo {
  constructor(private db: Db, private messageLogDays = 7) {}

  /** Marks a one-time number as used. False if it was used before (scope SEC-03). */
  async useOnce(key: string, expiresAt: Date): Promise<boolean> {
    try {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.ephemeral, Item: { PK: `ONCE#${key}`, SK: 'ONCE', ttl: Math.floor(expiresAt.getTime() / 1000) },
        ConditionExpression: 'attribute_not_exists(PK)',
      }));
      return true;
    } catch (err) {
      if (isConditionFailed(err)) return false;
      throw err;
    }
  }

  // ---------- sessions ----------
  /** Starts a session: returns the cookie value (only its hash is stored) and the stored record. */
  async createSession(s: Omit<Session, 'tokenHash'>): Promise<{ raw: string; session: Session }> {
    const raw = randomBytes(32).toString('base64url');
    const session: Session = { ...s, tokenHash: createHash('sha256').update(raw).digest('base64url') };
    await this.putSession(session);
    return { raw, session };
  }

  /** The session for a cookie value, or null. */
  async sessionForToken(raw: string): Promise<Session | null> {
    return this.getSession(createHash('sha256').update(raw).digest('base64url'));
  }

  async putSession(s: Session): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: `SESS#${s.tokenHash}`, SK: 'SESS', GSI1PK: `USER#${s.userId}#SESS`, GSI1SK: s.createdAt, ...s, ttl: epoch(s.expiresAt) },
    }));
  }

  async getSession(tokenHash: string): Promise<Session | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.ephemeral, Key: { PK: `SESS#${tokenHash}`, SK: 'SESS' } }));
    return (r.Item as Session | undefined) ?? null;
  }

  async touchSession(tokenHash: string, lastUsedAt: string, expiresAt: string): Promise<void> {
    await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.ephemeral, Key: { PK: `SESS#${tokenHash}`, SK: 'SESS' },
      UpdateExpression: 'SET lastUsedAt = :u, expiresAt = :e, #ttl = :t',
      ConditionExpression: 'attribute_exists(PK)',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':u': lastUsedAt, ':e': expiresAt, ':t': epoch(expiresAt) },
    })).catch((err) => { if (!isConditionFailed(err)) throw err; });
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.ephemeral, Key: { PK: `SESS#${tokenHash}`, SK: 'SESS' } }));
  }

  async deleteUserSessions(userId: string, exceptTokenHash?: string): Promise<number> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': `USER#${userId}#SESS` },
    }));
    let n = 0;
    for (const i of r.Items ?? []) {
      if (i.tokenHash === exceptTokenHash) continue;
      await this.deleteSession(i.tokenHash as string);
      n++;
    }
    return n;
  }

  /** Every session of a user, newest first, for "My profile". */
  async userSessions(userId: string): Promise<Session[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': `USER#${userId}#SESS` },
    }));
    const all = await Promise.all((r.Items ?? []).map((i) => this.getSession(i.tokenHash as string)));
    return all.filter((s): s is Session => s !== null).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  }

  // ---------- short-lived values (second-step sign-in, authenticator setup) ----------

  async putTemp(key: string, value: Record<string, unknown>, expiresAt: string): Promise<void> {
    await this.db.doc.send(new PutCommand({ TableName: this.db.t.ephemeral, Item: { PK: `TMP#${key}`, SK: 'TMP', value, expiresAt, ttl: epoch(expiresAt) } }));
  }

  /** The value if it has not expired. */
  async getTemp<T>(key: string, now: Date): Promise<T | null> {
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.ephemeral, Key: { PK: `TMP#${key}`, SK: 'TMP' } }));
    if (!r.Item || Date.parse(r.Item.expiresAt as string) <= now.getTime()) return null;
    return r.Item.value as T;
  }

  async deleteTemp(key: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.ephemeral, Key: { PK: `TMP#${key}`, SK: 'TMP' } }));
  }

  // ---------- Live connections (AWS: API Gateway WebSocket) ----------

  /** API Gateway closes a WebSocket after 2 hours at most; the item outlives it a little. */
  async putWsConnection(c: WsConnection): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: 'WSCONN', SK: c.connectionId, GSI1PK: `USER#${c.userId}#WS`, GSI1SK: c.connectionId, ...c, ttl: epoch(c.connectedAt) + 3 * 3600 },
    }));
  }

  async wsConnections(): Promise<WsConnection[]> {
    const out: WsConnection[] = [];
    let start: Record<string, unknown> | undefined;
    do {
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'WSCONN' }, ...(start ? { ExclusiveStartKey: start } : {}),
      }));
      for (const i of r.Items ?? []) out.push({ connectionId: i.connectionId as string, userId: i.userId as string, siteIds: i.siteIds as WsConnection['siteIds'], ...(Array.isArray(i.deviceIds) ? { deviceIds: i.deviceIds as string[] } : {}), connectedAt: i.connectedAt as string });
      start = r.LastEvaluatedKey;
    } while (start);
    return out;
  }

  async userWsConnections(userId: string): Promise<string[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': `USER#${userId}#WS` },
    }));
    return (r.Items ?? []).map((i) => i.connectionId as string);
  }

  async deleteWsConnection(connectionId: string): Promise<void> {
    await this.db.doc.send(new DeleteCommand({ TableName: this.db.t.ephemeral, Key: { PK: 'WSCONN', SK: connectionId } }));
  }

  // ---------- WebSocket tickets ----------
  async putTicket(ticketHash: string, userId: string, sessionHash: string, expiresAt: string): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: `WST#${ticketHash}`, SK: 'WST', userId, sessionHash, expiresAt, ttl: epoch(expiresAt) },
    }));
  }

  /** Single use: the ticket is deleted as it is read, so a second use finds nothing. */
  async consumeTicket(ticketHash: string): Promise<{ userId: string; sessionHash: string; expiresAt: string } | null> {
    try {
      const r = await this.db.doc.send(new DeleteCommand({
        TableName: this.db.t.ephemeral, Key: { PK: `WST#${ticketHash}`, SK: 'WST' },
        ConditionExpression: 'attribute_exists(PK)', ReturnValues: 'ALL_OLD',
      }));
      const a = r.Attributes;
      return a ? { userId: a.userId as string, sessionHash: a.sessionHash as string, expiresAt: a.expiresAt as string } : null;
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
  }

  // ---------- password reset links ----------
  async putResetToken(tokenHash: string, userId: string, expiresAt: string): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: `RESET#${tokenHash}`, SK: 'RESET', userId, expiresAt, ttl: epoch(expiresAt) },
    }));
  }

  /** Single use, like WebSocket tickets. The caller still checks expiresAt (TTL deletion is lazy). */
  async consumeResetToken(tokenHash: string): Promise<{ userId: string; expiresAt: string } | null> {
    try {
      const r = await this.db.doc.send(new DeleteCommand({
        TableName: this.db.t.ephemeral, Key: { PK: `RESET#${tokenHash}`, SK: 'RESET' },
        ConditionExpression: 'attribute_exists(PK)', ReturnValues: 'ALL_OLD',
      }));
      const a = r.Attributes;
      return a ? { userId: a.userId as string, expiresAt: a.expiresAt as string } : null;
    } catch (err) {
      if (isConditionFailed(err)) return null;
      throw err;
    }
  }

  // ---------- development email outbox ----------
  async putOutbox(e: { id: string; at: string; to: string[]; subject: string; text: string }, keepDays = this.messageLogDays): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral, Item: { PK: 'OUTBOX', SK: `${e.at}#${e.id}`, ...e, ttl: epoch(e.at) + keepDays * 86400 },
    }));
  }

  async outbox(limit = 50): Promise<{ id: string; at: string; to: string[]; subject: string; text: string }[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'OUTBOX' },
      ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).map((it) => ({ id: String(it.id), at: String(it.at), to: it.to as string[], subject: String(it.subject), text: String(it.text) }));
  }

  // ---------- rate limits ----------
  /** Adds one to a fixed-window counter and returns the new count. */
  async hit(key: string, windowSec: number, now: Date): Promise<number> {
    const window = Math.floor(now.getTime() / 1000 / windowSec);
    const r = await this.db.doc.send(new UpdateCommand({
      TableName: this.db.t.ephemeral, Key: { PK: `RL#${key}#${window}`, SK: 'RL' },
      UpdateExpression: 'ADD hits :one SET #ttl = :t',
      ExpressionAttributeNames: { '#ttl': 'ttl' },
      ExpressionAttributeValues: { ':one': 1, ':t': (window + 1) * windowSec + 60 },
      ReturnValues: 'UPDATED_NEW',
    }));
    return Number(r.Attributes?.hits ?? 1);
  }

  async peek(key: string, windowSec: number, now: Date): Promise<number> {
    const window = Math.floor(now.getTime() / 1000 / windowSec);
    const r = await this.db.doc.send(new GetCommand({ TableName: this.db.t.ephemeral, Key: { PK: `RL#${key}#${window}`, SK: 'RL' } }));
    return Number(r.Item?.hits ?? 0);
  }

  // ---------- message log (Live messages page, rejected messages) ----------
  async logMessage(e: MessageLogEntry, rid: string, keepDays = 7): Promise<void> {
    const entry = { ...e, body: e.body.length > MAX_LOG_BODY ? `${e.body.slice(0, MAX_LOG_BODY)}…` : e.body };
    const ttl = epoch(e.at) + keepDays * 86400;
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral, Item: { PK: `LOG#${e.at.slice(0, 16)}`, SK: `${e.at}#${rid}`, ...entry, ttl },
    }));
    if (e.result === 'rejected' || e.result === 'partial') {
      await this.db.doc.send(new PutCommand({
        TableName: this.db.t.ephemeral, Item: { PK: `REJ#${e.at.slice(0, 10)}`, SK: `${e.at}#${rid}`, ...entry, ttl },
      }));
    }
  }

  /** What a device sent about itself (replies, update progress), kept as long as Settings says (scope 11.4). */
  async keepDeviceMessage(deviceId: string, at: string, body: string, rid: string, keepMonths: number): Promise<void> {
    await this.db.doc.send(new PutCommand({
      TableName: this.db.t.ephemeral,
      Item: { PK: `DEVMSG#${deviceId}`, SK: `${at}#${rid}`, at, body: body.slice(0, 1000), ttl: epoch(at) + Math.round(keepMonths * 30.44 * 86400) },
    }));
  }
  async deviceMessages(deviceId: string, now: Date, limit = 50): Promise<{ at: string; body: string }[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `DEVMSG#${deviceId}` }, ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).filter((i) => (i.ttl as number) > now.getTime() / 1000).map((i) => ({ at: i.at as string, body: i.body as string }));
  }

  /** Recent log entries, newest first, reading minute buckets backwards. */
  async recentMessages(now: Date, minutes: number, limit: number): Promise<MessageLogEntry[]> {
    const out: MessageLogEntry[] = [];
    for (let i = 0; i < minutes && out.length < limit; i++) {
      const bucket = new Date(now.getTime() - i * 60_000).toISOString().slice(0, 16);
      const r = await this.db.doc.send(new QueryCommand({
        TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `LOG#${bucket}` },
        ScanIndexForward: false, Limit: limit - out.length,
      }));
      (r.Items ?? []).forEach((it) => out.push(logItem(it)));
    }
    return out;
  }

  async rejectedOn(day: string, limit = 200): Promise<MessageLogEntry[]> {
    const r = await this.db.doc.send(new QueryCommand({
      TableName: this.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': `REJ#${day}` },
      ScanIndexForward: false, Limit: limit,
    }));
    return (r.Items ?? []).map(logItem);
  }
}

function logItem(it: Record<string, unknown>): MessageLogEntry & { id: string } {
  const { PK: _a, SK, ttl: _t, ...rest } = it;
  return { ...(rest as unknown as MessageLogEntry), id: String(SK) };
}
