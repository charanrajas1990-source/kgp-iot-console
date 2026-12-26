import { DynamoDBClient, type DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import type { Config } from '../config.ts';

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

export function createDb(config: Pick<Config, 'ddbEndpoint' | 'region' | 'tablePrefix'>, credentials?: DynamoDBClientConfig['credentials']): Db {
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
