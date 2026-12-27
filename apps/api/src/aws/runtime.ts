import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { loadConfig, type Config } from '../config.ts';
import { IngestHealth } from '../domain/ingest.ts';
import { createNotifier, type Notifier } from '../notify/notifier.ts';
import { createStores, type Stores } from '../store/index.ts';
import { ApiGatewayLivePush, ApiGatewaySender } from './live-push.ts';
import { IotDataCommandPublisher } from './publisher.ts';

export interface AwsRuntime {
  config: Config;
  stores: Stores;
  push: ApiGatewayLivePush;
  publisher: IotDataCommandPublisher;
  notifier: Notifier;
  health: IngestHealth;
  clock: () => Date;
  log: (msg: string) => void;
}

/** One JSON line per message, so CloudWatch Logs Insights can filter on level. Never logs request bodies. */
export const log = (level: 'info' | 'warn' | 'error') => (msg: string) => {
  console[level === 'info' ? 'log' : level](JSON.stringify({ level, msg }));
};

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set. The CDK stack sets it on every Lambda.`);
  return v;
}

/**
 * Values that are not in the Lambda's environment:
 * - ORIGIN_VERIFY from Secrets Manager (the shared secret CloudFront sends). The keys for sealed passwords
 *   and phone notifications are made from it;
 * - WEB_ORIGIN from SSM Parameter Store (the console address, known only after CloudFront exists).
 */
async function loadRemoteSettings(): Promise<void> {
  const region = process.env.AWS_REGION;
  if (!process.env.ORIGIN_VERIFY && process.env.ORIGIN_VERIFY_SECRET_ARN) {
    const r = await new SecretsManagerClient({ region }).send(new GetSecretValueCommand({ SecretId: process.env.ORIGIN_VERIFY_SECRET_ARN }));
    if (!r.SecretString) throw new Error('The origin-verify secret is empty');
    process.env.ORIGIN_VERIFY = r.SecretString;
  }
  if (!process.env.WEB_ORIGIN && process.env.WEB_ORIGIN_PARAM) {
    const r = await new SSMClient({ region }).send(new GetParameterCommand({ Name: process.env.WEB_ORIGIN_PARAM }));
    if (!r.Parameter?.Value) throw new Error('The web origin parameter is empty');
    process.env.WEB_ORIGIN = r.Parameter.Value;
  }
}

let runtime: Promise<AwsRuntime> | undefined;

/** Built once per Lambda instance and reused by every invocation. */
export function awsRuntime(): Promise<AwsRuntime> {
  runtime ??= (async () => {
    await loadRemoteSettings();
    const config = loadConfig();
    if (!config.production) throw new Error('The AWS handlers run with APP_ENV=production only.');
    const stores = createStores(config);
    const clock = () => new Date();
    const warn = log('warn');
    const push = new ApiGatewayLivePush(stores.ephemeral, new ApiGatewaySender(need('WS_MANAGEMENT_URL'), config.region), warn);
    const publisher = IotDataCommandPublisher.create(need('IOT_DATA_ENDPOINT'), config.region);
    const notifier = createNotifier(config, stores, clock, config.originVerify ? Buffer.from(config.originVerify) : undefined, warn);
    return { config, stores, push, publisher, notifier, health: new IngestHealth(), clock, log: warn };
  })().catch((err: unknown) => { runtime = undefined; throw err; });
  return runtime;
}
