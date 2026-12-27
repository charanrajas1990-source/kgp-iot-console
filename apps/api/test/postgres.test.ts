/** The PostgreSQL side: its expressions always; the database itself with `pnpm test:postgres`. */
import { randomBytes } from 'node:crypto';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createDb, isConditionFailed, type Db } from '../src/store/db.ts';
import { applyUpdate, connectPostgres, holds, removeExpired } from '../src/store/postgres.ts';
import { ensureTables } from '../src/store/tables.ts';

describe('expressions', () => {
  const it1 = { PK: 'a', n: 2, s: 'x', deep: { v: 1 } };
  it('conditions follow the DynamoDB rules', () => {
    const yes = (e: string, v = {}, n = {}) => expect(holds(e, it1, n, v), e).toBe(true);
    const no = (e: string, v = {}, n = {}) => expect(holds(e, it1, n, v), e).toBe(false);
    yes('attribute_exists(PK) AND (attribute_not_exists(z) OR z < :a)', { ':a': 1 });
    no('attribute_not_exists(PK) OR n > :a', { ':a': 2 });
    yes('#d.#v = :a', { ':a': 1 }, { '#d': 'deep', '#v': 'v' });
    yes('s IN (:a, :b)', { ':a': 'y', ':b': 'x' });
    no('z IN (:a)', { ':a': 'y' });
    no('z = :a', { ':a': 1 });
    yes('z <> :a', { ':a': 1 });
    no('n < :a', { ':a': '9' }); // a number never compares with text
    no('NOT attribute_exists(PK)');
    expect(holds('attribute_not_exists(PK)', undefined, {}, {})).toBe(true);
    expect(() => holds('size(PK) > :a', it1, {}, { ':a': 1 })).toThrow();
    expect(() => holds('n = :missing', it1, {}, {})).toThrow();
  });
  it('updates change a copy, from the values before the update', () => {
    const r = applyUpdate('SET a = if_not_exists(a, :one), b = n, n = n + :one, deep.v = :nine REMOVE s ADD hits :one', it1, {}, { ':one': 1, ':nine': 9 });
    expect(r).toEqual({ PK: 'a', a: 1, b: 2, n: 3, deep: { v: 9 }, hits: 1 });
    expect(it1.n).toBe(2);
    expect(() => applyUpdate('SET nope.v = :one', it1, {}, { ':one': 1 })).toThrow();
  });
});

describe('settings', () => {
  it('the demo may only use its own tables, and two databases at once are refused', () => {
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_TABLE_PREFIX: 'kgp-console-', DATABASE_URL: 'postgresql://x/y' })).toThrow(/kgp-console-demo-/);
    expect(() => loadConfig({ APP_ENV: 'test', DDB_ENDPOINT: 'http://127.0.0.1:1', DATABASE_URL: 'postgresql://x/y' })).toThrow(/not both/);
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)('the database', () => {
  let db: Db;
  beforeAll(async () => {
    db = createDb(loadConfig({ APP_ENV: 'test', DATABASE_URL: url, DDB_TABLE_PREFIX: `p${randomBytes(3).toString('hex')}-` }));
    await ensureTables(db);
    await ensureTables(db); // safe to run again
  });
  afterAll(async () => { await db?.sql?.end(); });
  const key = (PK: string, SK = 'x') => ({ TableName: db.t.main, Key: { PK, SK } });

  it('many writers at once lose nothing, and only one wins a condition', async () => {
    await Promise.all(Array.from({ length: 40 }, () => db.doc.send(new UpdateCommand({ ...key('count'), UpdateExpression: 'ADD n :one', ExpressionAttributeValues: { ':one': 1 } }))));
    expect((await db.doc.send(new GetCommand(key('count')))).Item?.n).toBe(40);
    const r = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => db.doc.send(new PutCommand({ TableName: db.t.main, Item: { PK: 'one', SK: 'x', i }, ConditionExpression: 'attribute_not_exists(PK)' }))));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(r.every((x) => x.status === 'fulfilled' || isConditionFailed(x.reason))).toBe(true);
  });

  it('keeps files, odd text and paging exact', async () => {
    const bytes = new Uint8Array(randomBytes(3000));
    const text = `'; DROP TABLE x; -- "తెలుగు" \\u0000 \u0000 end`;
    await db.doc.send(new PutCommand({ TableName: db.t.main, Item: { PK: 'file', SK: 'x', bytes, text, gone: undefined } }));
    const back = (await db.doc.send(new GetCommand(key('file')))).Item!;
    expect(Buffer.compare(Buffer.from(back.bytes as Uint8Array), Buffer.from(bytes))).toBe(0);
    expect(back.text).toBe(text.replace('\u0000', '�'));
    expect('gone' in back).toBe(false);
    // Same index key for all: paging must not skip or repeat any.
    await Promise.all(Array.from({ length: 25 }, (_, i) => db.doc.send(new PutCommand({ TableName: db.t.main, Item: { PK: `pg${i}`, SK: 'x', GSI1PK: 'PAGE', GSI1SK: 'same' } }))));
    for (const ScanIndexForward of [true, false]) {
      const seen: string[] = [];
      let start: Record<string, unknown> | undefined;
      do {
        const r = await db.doc.send(new QueryCommand({ TableName: db.t.main, IndexName: 'GSI1', KeyConditionExpression: 'GSI1PK = :p', ExpressionAttributeValues: { ':p': 'PAGE' }, Limit: 7, ScanIndexForward, ExclusiveStartKey: start }));
        seen.push(...r.Items!.map((x) => x.PK as string));
        start = r.LastEvaluatedKey;
      } while (start);
      expect(seen).toHaveLength(25);
      expect(new Set(seen).size).toBe(25);
    }
  });

  it('audit records cannot be changed or removed, even with the server\'s own sign-in', async () => {
    const T = db.t.audit;
    await db.doc.send(new PutCommand({ TableName: T, Item: { PK: 'A', SK: '1', what: 'true' } }));
    await expect(db.doc.send(new PutCommand({ TableName: T, Item: { PK: 'A', SK: '1', what: 'changed' } }))).rejects.toThrow(/cannot be changed/);
    await expect(db.doc.send(new DeleteCommand({ TableName: T, Key: { PK: 'A', SK: '1' } }))).rejects.toThrow(/cannot be changed/);
    await expect(db.sql!.query(`TRUNCATE "${T}"`)).rejects.toThrow(/cannot be changed/);
    expect((await db.doc.send(new GetCommand({ TableName: T, Key: { PK: 'A', SK: '1' } }))).Item?.what).toBe('true');
  });

  it('another database user sees no rows, even when given access to the table', async () => {
    // Like the "anon" and "authenticated" users of Supabase's public web interface.
    const role = `anon_${randomBytes(3).toString('hex')}`;
    const word = randomBytes(9).toString('hex');
    await db.sql!.query(`CREATE ROLE ${role} LOGIN PASSWORD '${word}'`);
    await db.sql!.query(`GRANT ALL ON "${db.t.main}", "${db.t.audit}" TO ${role}`);
    const u = new URL(url!); u.username = role; u.password = word;
    const other = connectPostgres(u.toString(), { max: 1 });
    try {
      expect((await other.query(`SELECT * FROM "${db.t.main}"`)).rows).toHaveLength(0);
      expect((await other.query(`SELECT * FROM "${db.t.audit}"`)).rows).toHaveLength(0);
      await expect(other.query(`INSERT INTO "${db.t.main}" (pk, sk, data) VALUES ('a', 'b', '{}')`)).rejects.toThrow(/row-level security|permission denied/);
    } finally { await other.end(); }
  });

  it('removes records past their time and keeps the rest', async () => {
    const now = Math.floor(Date.now() / 1000);
    for (const [SK, ttl] of [['old', now - 5], ['new', now + 500]] as const) await db.doc.send(new PutCommand({ TableName: db.t.telemetry, Item: { PK: 'd', SK, ttl } }));
    await db.doc.send(new PutCommand({ TableName: db.t.telemetry, Item: { PK: 'd', SK: 'forever' } }));
    expect(await removeExpired(db.sql!, db.t, new Date())).toBe(1);
    const r = await db.doc.send(new QueryCommand({ TableName: db.t.telemetry, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'd' } }));
    expect(r.Items!.map((x) => x.SK)).toEqual(['forever', 'new']);
  });
});
