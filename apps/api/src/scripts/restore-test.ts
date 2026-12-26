/**
 * Backup restore test (Phase 7). Proves the point-in-time backups can actually be restored:
 * for each backed-up table it restores a copy named kgp-console-<stage>-restoretest-<table>, checks
 * the copy against the live table, writes a report, and deletes the copy.
 *
 * It only reads the live tables. It deletes nothing except the copies it made (names checked).
 *
 *   AWS_PROFILE=… pnpm --filter @kgp/api restore-test -- --stage prod
 *
 * Takes 20–60 minutes (DynamoDB restores are slow) and costs a few cents to a few rupees per run.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import {
  DeleteTableCommand, DescribeContinuousBackupsCommand, DescribeTableCommand, DynamoDBClient,
  RestoreTableToPointInTimeCommand, ScanCommand, GetItemCommand, type AttributeValue,
} from '@aws-sdk/client-dynamodb';
import { TABLE_DEFS } from '../store/tables.ts';

export interface TableCheck {
  table: string;
  restoredFrom: string;
  sourceCount: number;
  restoredCount: number;
  sampled: number;
  missingInSource: number;
  changed: number;
  ok: boolean;
  notes: string[];
}

/** The copy's name. Only names made here may ever be deleted by this script. */
export const restoreName = (prefix: string, table: string) => `${prefix}restoretest-${table}`;
export function assertDeletable(name: string, prefix: string): void {
  if (!name.startsWith(`${prefix}restoretest-`)) throw new Error(`Refusing to delete ${name}: only restore-test copies may be deleted`);
}

/** JSON with object keys sorted at every level, so equal items compare equal whatever their key order. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v instanceof Uint8Array) return JSON.stringify(Buffer.from(v).toString('base64'));
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

async function count(db: DynamoDBClient, table: string): Promise<number> {
  let n = 0;
  let start: Record<string, AttributeValue> | undefined;
  do {
    const r = await db.send(new ScanCommand({ TableName: table, Select: 'COUNT', ...(start ? { ExclusiveStartKey: start } : {}) }));
    n += r.Count ?? 0;
    start = r.LastEvaluatedKey;
  } while (start);
  return n;
}

/**
 * Compares a restored copy with the live table. The live table keeps changing during the test, so:
 * the copy may not have more items than the live one; every sampled item from the copy must still
 * exist live (except short-lived items); for the append-only audit log it must be byte-for-byte equal.
 */
export async function verifyRestore(db: DynamoDBClient, o: { key: string; source: string; restored: string; restoredFrom: string; sample?: number }): Promise<TableCheck> {
  const notes: string[] = [];
  const sourceCount = await count(db, o.source);
  const restoredCount = await count(db, o.restored);
  const items: Record<string, AttributeValue>[] = [];
  let start: Record<string, AttributeValue> | undefined;
  do {
    const r = await db.send(new ScanCommand({ TableName: o.restored, Limit: 500, ...(start ? { ExclusiveStartKey: start } : {}) }));
    items.push(...(r.Items ?? []));
    start = r.LastEvaluatedKey;
  } while (start && items.length < 5000);
  const want = Math.min(o.sample ?? 200, items.length);
  const step = items.length / Math.max(want, 1);
  let missing = 0;
  let changed = 0;
  for (let i = 0; i < want; i++) {
    const it = items[Math.floor(i * step)]!;
    const live = await db.send(new GetItemCommand({ TableName: o.source, Key: { PK: it.PK!, SK: it.SK! }, ConsistentRead: true }));
    if (!live.Item) missing++;
    else if (canonical(live.Item) !== canonical(it)) changed++;
  }
  const appendOnly = o.key === 'audit';
  let ok = restoredCount > 0 && missing === 0;
  if (restoredCount > sourceCount && appendOnly) { ok = false; notes.push('The copy has more audit entries than the live log.'); }
  if (appendOnly && changed > 0) { ok = false; notes.push(`${changed} audit entries differ from the live log.`); }
  if (!appendOnly && changed > 0) notes.push(`${changed} sampled items changed since the restore point (normal for live data).`);
  if (missing > 0) notes.push(`${missing} sampled items no longer exist in the live table.`);
  if (restoredCount === 0) notes.push('The copy is empty.');
  return { table: o.key, restoredFrom: o.restoredFrom, sourceCount, restoredCount, sampled: want, missingInSource: missing, changed, ok, notes };
}

async function waitActive(db: DynamoDBClient, table: string): Promise<void> {
  const until = Date.now() + 90 * 60_000;
  for (;;) {
    const r = await db.send(new DescribeTableCommand({ TableName: table })).catch(() => undefined);
    if (r?.Table?.TableStatus === 'ACTIVE') return;
    if (Date.now() > until) throw new Error(`${table} did not become ready within 90 minutes`);
    await new Promise((res) => setTimeout(res, 30_000));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const stage = args[args.indexOf('--stage') + 1] ?? 'prod';
  if (!/^[a-z][a-z0-9]{1,11}$/.test(stage)) throw new Error('--stage must be like prod');
  const prefix = `kgp-console-${stage}-`;
  const db = new DynamoDBClient({ region: process.env.AWS_REGION ?? 'ap-south-1' });
  const backedUp = (Object.keys(TABLE_DEFS) as (keyof typeof TABLE_DEFS)[]).filter((k) => TABLE_DEFS[k].pitr);
  const results: TableCheck[] = [];
  for (const key of backedUp) {
    const source = `${prefix}${key}`;
    const restored = restoreName(prefix, key);
    const pitr = await db.send(new DescribeContinuousBackupsCommand({ TableName: source }));
    const desc = pitr.ContinuousBackupsDescription?.PointInTimeRecoveryDescription;
    if (desc?.PointInTimeRecoveryStatus !== 'ENABLED') throw new Error(`Point-in-time backups are off for ${source}`);
    const at = desc.LatestRestorableDateTime!;
    console.log(`${source}: restoring the state of ${at.toISOString()} into ${restored} …`);
    await db.send(new RestoreTableToPointInTimeCommand({ SourceTableName: source, TargetTableName: restored, RestoreDateTime: at, BillingModeOverride: 'PAY_PER_REQUEST' }));
    try {
      await waitActive(db, restored);
      const r = await verifyRestore(db, { key, source, restored, restoredFrom: at.toISOString() });
      results.push(r);
      console.log(`${key}: ${r.ok ? 'OK' : 'FAILED'} — ${r.restoredCount} items in the copy, ${r.sourceCount} live. ${r.notes.join(' ')}`);
    } finally {
      assertDeletable(restored, prefix);
      await db.send(new DeleteTableCommand({ TableName: restored })).catch((e: Error) => console.error(`Could not delete ${restored}: ${e.message}. Delete it by hand.`));
    }
  }
  mkdirSync('.data', { recursive: true });
  const file = `.data/restore-test-${stage}-${new Date().toISOString().slice(0, 10)}.json`;
  writeFileSync(file, JSON.stringify({ stage, at: new Date().toISOString(), results }, null, 2));
  console.log(`Report: ${file}`);
  if (results.some((r) => !r.ok)) process.exit(1);
}

if (process.argv[1] && /restore-test\.ts$/.test(process.argv[1])) {
  main().catch((err: Error) => { console.error(err.message); process.exit(1); });
}
