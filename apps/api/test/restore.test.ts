/**
 * The backup restore test's checks. In AWS the copy comes from a point-in-time restore; here the
 * local emulator has no restores, so the copy is made by copying items. The checks are the same.
 */
import { CreateTableCommand, PutItemCommand, ScanCommand, DeleteItemCommand, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertDeletable, canonical, restoreName, verifyRestore } from '../src/scripts/restore-test.ts';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
let prefix: string;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  prefix = h.stores.db.t.main.replace(/main$/, '');
  // Some real activity: sign-ins and changes write the audit log.
  const { client } = await signedIn(h, 'Admin', '*');
  await client.req('PUT', '/api/manage/sites/site_a', { name: 'Bhimavaram', order: 1 });
  await client.req('PUT', '/api/manage/sites/site_b', { name: 'Palakollu', order: 2 });
}, 60_000);
afterAll(async () => { await h?.stop(); });

async function copy(source: string, target: string) {
  await h.stores.db.raw.send(new CreateTableCommand({
    TableName: target, BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [{ AttributeName: 'PK', AttributeType: 'S' }, { AttributeName: 'SK', AttributeType: 'S' }],
    KeySchema: [{ AttributeName: 'PK', KeyType: 'HASH' }, { AttributeName: 'SK', KeyType: 'RANGE' }],
  }));
  // The emulator, like DynamoDB, may take a moment to make a new table usable.
  await waitUntilTableExists({ client: h.stores.db.raw, maxWaitTime: 30, minDelay: 0.1, maxDelay: 0.5 }, { TableName: target });
  const r = await h.stores.db.raw.send(new ScanCommand({ TableName: source }));
  for (const it of r.Items ?? []) await h.stores.db.raw.send(new PutItemCommand({ TableName: target, Item: it }));
  return r.Items ?? [];
}

describe.skipIf(process.env.TEST_DATABASE_URL)('backup restore test', () => {
  it('passes for a faithful copy of the audit log and the main table', async () => {
    for (const key of ['audit', 'main']) {
      const source = `${prefix}${key}`;
      const restored = restoreName(prefix, key);
      const items = await copy(source, restored);
      expect(items.length).toBeGreaterThan(0);
      const r = await verifyRestore(h.stores.db.raw, { key, source, restored, restoredFrom: new Date().toISOString() });
      expect(r, JSON.stringify(r)).toMatchObject({ ok: true, missingInSource: 0, changed: 0 });
      expect(r.restoredCount).toBe(r.sourceCount);
    }
  });

  it('fails when an audit entry in the copy differs from the live log', async () => {
    const restored = restoreName(prefix, 'audit');
    const [first] = (await h.stores.db.raw.send(new ScanCommand({ TableName: restored, Limit: 1 }))).Items!;
    await h.stores.db.raw.send(new PutItemCommand({ TableName: restored, Item: { ...first!, detail: { S: 'tampered' } } }));
    const r = await verifyRestore(h.stores.db.raw, { key: 'audit', source: `${prefix}audit`, restored, restoredFrom: 'x', sample: 1000 });
    expect(r.ok).toBe(false);
    expect(r.notes.join(' ')).toMatch(/differ/);
  });

  it('reports items that no longer exist live', async () => {
    const restored = restoreName(prefix, 'main');
    await h.stores.db.raw.send(new PutItemCommand({ TableName: restored, Item: { PK: { S: 'GHOST' }, SK: { S: 'X' } } }));
    const r = await verifyRestore(h.stores.db.raw, { key: 'main', source: `${prefix}main`, restored, restoredFrom: 'x', sample: 1000 });
    expect(r.ok).toBe(false);
    expect(r.missingInSource).toBe(1);
    await h.stores.db.raw.send(new DeleteItemCommand({ TableName: restored, Key: { PK: { S: 'GHOST' }, SK: { S: 'X' } } }));
  });

  it('compares items whatever their key order, at every level', () => {
    expect(canonical({ b: { S: '1' }, a: { M: { y: { N: '2' }, x: { S: 'z' } } } })).toBe(canonical({ a: { M: { x: { S: 'z' }, y: { N: '2' } } }, b: { S: '1' } }));
    expect(canonical({ a: { S: 'one' } })).not.toBe(canonical({ a: { S: 'two' } }));
  });

  it('only ever deletes its own copies', () => {
    expect(() => assertDeletable('kgp-console-prod-main', 'kgp-console-prod-')).toThrow(/Refusing/);
    expect(() => assertDeletable('kgp-console-prod-audit', 'kgp-console-prod-')).toThrow(/Refusing/);
    expect(() => assertDeletable('kgp-console-prod-restoretest-audit', 'kgp-console-prod-')).not.toThrow();
  });
});
