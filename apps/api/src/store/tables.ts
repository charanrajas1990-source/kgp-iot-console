import {
  CreateTableCommand,
  DescribeTableCommand,
  UpdateContinuousBackupsCommand,
  UpdateTimeToLiveCommand,
  type CreateTableCommandInput,
  waitUntilTableExists,
} from '@aws-sdk/client-dynamodb';
import type { Db } from './db.ts';
import { ensurePostgres } from './postgres.ts';

type Def = { name: string; gsis: string[]; ttl?: string; pitr: boolean };

/** The five tables. The CDK stack (infra) creates the same in AWS; a test keeps the two in step. */
export const TABLE_DEFS = {
  main: { gsis: ['GSI1', 'GSI2'], pitr: true },
  telemetry: { gsis: [], ttl: 'ttl', pitr: false },
  summaries: { gsis: [], pitr: true },
  audit: { gsis: ['GSI1', 'GSI2'], pitr: true },
  ephemeral: { gsis: ['GSI1'], ttl: 'ttl', pitr: false },
} as const satisfies Record<keyof Db['t'], Omit<Def, 'name'>>;

function input(def: Def): CreateTableCommandInput {
  const attrs = new Set(['PK', 'SK']);
  def.gsis.forEach((g) => { attrs.add(`${g}PK`); attrs.add(`${g}SK`); });
  return {
    TableName: def.name,
    BillingMode: 'PAY_PER_REQUEST',
    AttributeDefinitions: [...attrs].map((a) => ({ AttributeName: a, AttributeType: 'S' })),
    KeySchema: [
      { AttributeName: 'PK', KeyType: 'HASH' },
      { AttributeName: 'SK', KeyType: 'RANGE' },
    ],
    ...(def.gsis.length
      ? {
          GlobalSecondaryIndexes: def.gsis.map((g) => ({
            IndexName: g,
            KeySchema: [
              { AttributeName: `${g}PK`, KeyType: 'HASH' },
              { AttributeName: `${g}SK`, KeyType: 'RANGE' },
            ],
            Projection: { ProjectionType: 'ALL' },
          })),
        }
      : {}),
  };
}

/**
 * Creates the tables if missing. Used for local development and tests only; in AWS the CDK stack
 * owns the tables (same names, keys, TTL and point-in-time recovery settings).
 */
export async function ensureTables(db: Db, opts: { pitr?: boolean; waitForActive?: boolean } = {}): Promise<void> {
  if (db.sql) return ensurePostgres(db.sql, db.t);
  const defs: Def[] = (Object.keys(TABLE_DEFS) as (keyof typeof TABLE_DEFS)[]).map((k) => ({ name: db.t[k], ...TABLE_DEFS[k], gsis: [...TABLE_DEFS[k].gsis], pitr: TABLE_DEFS[k].pitr && opts.pitr !== false }));
  for (const def of defs) {
    try {
      await db.raw.send(new DescribeTableCommand({ TableName: def.name }));
      continue;
    } catch (err) {
      if ((err as { name?: string }).name !== 'ResourceNotFoundException') throw err;
    }
    await db.raw.send(new CreateTableCommand(input(def)));
    // In AWS a new table takes a few seconds; TTL cannot be switched on before it is ready.
    if (opts.waitForActive) await waitUntilTableExists({ client: db.raw, maxWaitTime: 300 }, { TableName: def.name });
    // The local emulator does not support these calls; DynamoDB Local and AWS do.
    if (def.ttl) {
      await db.raw
        .send(new UpdateTimeToLiveCommand({ TableName: def.name, TimeToLiveSpecification: { AttributeName: def.ttl, Enabled: true } }))
        .catch(() => undefined);
    }
    if (def.pitr) {
      await db.raw
        .send(new UpdateContinuousBackupsCommand({ TableName: def.name, PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true } }))
        .catch(() => undefined);
    }
  }
}
