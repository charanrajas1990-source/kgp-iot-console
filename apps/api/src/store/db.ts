import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Config } from '../config.ts';
import { connectPostgres, PostgresDoc, type Sql } from './postgres.ts';

/** Tables of the real console on PostgreSQL. */
export const LIVE_TABLE_PREFIX = 'kgp-console-prod-';

export interface TableNames {
  main: string;
  telemetry: string;
  summaries: string;
  audit: string;
  ephemeral: string;
}

export interface Db {
  doc: DynamoDBDocumentClient;
  raw: DynamoDBClient;
  t: TableNames;
  /** Set when the console runs on PostgreSQL. */
  sql?: Sql;
}

export function tableNames(prefix: string): TableNames {
  return {
    main: `${prefix}main`,
    telemetry: `${prefix}telemetry`,
    summaries: `${prefix}summaries`,
    audit: `${prefix}audit`,
    ephemeral: `${prefix}ephemeral`,
  };
}

export function createDb(config: Pick<Config, 'ddbEndpoint' | 'region' | 'tablePrefix'> & Partial<Pick<Config, 'postgres'>>, credentials?: DynamoDBClientConfig['credentials']): Db {
  if (config.postgres) {
    const sql = connectPostgres(config.postgres.url, { max: config.postgres.max, ...(config.postgres.caFile ? { caFile: config.postgres.caFile } : {}) });
    // The repositories only call doc.send(); PostgresDoc answers the same commands. Table upkeep has its own path.
    const raw = { send: () => Promise.reject(new Error('This job is for DynamoDB only')) } as unknown as DynamoDBClient;
    return { doc: new PostgresDoc(sql) as unknown as DynamoDBDocumentClient, raw, t: tableNames(config.tablePrefix), sql };
  }
  const raw = new DynamoDBClient({
    region: config.region,
    ...(credentials && !config.ddbEndpoint ? { credentials } : {}),
    ...(config.ddbEndpoint
      ? { endpoint: config.ddbEndpoint, credentials: { accessKeyId: 'local', secretAccessKey: 'local' } }
      : {}),
  });
  const doc = DynamoDBDocumentClient.from(raw, {
    marshallOptions: { removeUndefinedValues: true, convertEmptyValues: false },
  });
  return { doc, raw, t: tableNames(config.tablePrefix) };
}

export function isConditionFailed(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'ConditionalCheckFailedException';
}

/** Deletes items by their keys, 25 per request, asking again for any the database put off. */
export async function deleteKeys(db: Pick<Db, 'doc'>, table: string, items: Record<string, unknown>[]): Promise<void> {
  for (let i = 0; i < items.length; i += 25) {
    let left: Record<string, unknown>[] | undefined = items.slice(i, i + 25).map((x) => ({ DeleteRequest: { Key: { PK: x.PK, SK: x.SK } } }));
    for (let attempt = 0; left?.length; attempt++) {
      if (attempt > 8) throw new Error('The database kept refusing deletions');
      const r = await db.doc.send(new BatchWriteCommand({ RequestItems: { [table]: left as never } }));
      left = r.UnprocessedItems?.[table] as Record<string, unknown>[] | undefined;
      if (left?.length) await new Promise((ok) => setTimeout(ok, 50 * 2 ** attempt));
    }
  }
}
