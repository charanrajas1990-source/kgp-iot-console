import { aws_logs as logs } from 'aws-cdk-lib';
import type { ConsoleSettings } from './stack.ts';

type Ctx = (key: string) => unknown;

const str = (ctx: Ctx, key: string): string | undefined => {
  const v = ctx(key);
  return v === undefined || v === '' ? undefined : String(v);
};

/**
 * Settings come from CDK context (`-c key=value` or cdk.context.json), never from code.
 * Unknowns from OPEN_QUESTIONS.md keep their stated defaults here.
 */
export function settingsFromContext(ctx: Ctx): ConsoleSettings {
  const stage = str(ctx, 'stage') ?? 'prod';
  if (!/^[a-z][a-z0-9]{1,11}$/.test(stage)) throw new Error('stage must be 2-12 lowercase letters or digits');
  const iotDataEndpoint = str(ctx, 'iotDataEndpoint');
  if (!iotDataEndpoint || !/^[a-z0-9]+-ats\.iot\.[a-z0-9-]+\.amazonaws\.com$/.test(iotDataEndpoint)) {
    throw new Error('Pass -c iotDataEndpoint=xxxx-ats.iot.ap-south-1.amazonaws.com (from: aws iot describe-endpoint --endpoint-type iot:Data-ATS)');
  }
  const domainName = str(ctx, 'domainName');
  const certificateArn = str(ctx, 'certificateArn');
  if (Boolean(domainName) !== Boolean(certificateArn)) throw new Error('domainName and certificateArn go together (certificate in us-east-1)');
  const alarmEmail = str(ctx, 'alarmEmail');
  if (alarmEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(alarmEmail)) throw new Error('alarmEmail is not an email address');
  const emailFrom = str(ctx, 'emailFrom');
  if (emailFrom && /example\.invalid/.test(emailFrom)) throw new Error('emailFrom is still the placeholder; leave it out until the client gives a sender (email stays off)');
  const budget = Number(str(ctx, 'monthlyBudgetUsd') ?? 60);
  if (!(budget > 0 && budget < 10_000)) throw new Error('monthlyBudgetUsd must be a number of US dollars');
  const days = Number(str(ctx, 'logRetentionDays') ?? 30);
  const retention = Object.values(logs.RetentionDays).find((v) => v === days) as logs.RetentionDays | undefined;
  if (!retention) throw new Error('logRetentionDays must be a CloudWatch value such as 14, 30, 90, 180 or 365');
  return {
    stage,
    iotDataEndpoint: `https://${iotDataEndpoint}`,
    ...(alarmEmail ? { alarmEmail } : {}),
    monthlyBudgetUsd: budget,
    logRetentionDays: retention,
    ...(domainName && certificateArn ? { domainName, certificateArn } : {}),
    ...(emailFrom ? { emailFrom } : {}),
    // Same defaults as apps/api/src/config.ts (open question 1: the client's real topics).
    telemetryTopicFilter: str(ctx, 'telemetryTopicFilter') ?? 'devices/+/telemetry',
    statusTopicFilter: str(ctx, 'statusTopicFilter') ?? 'devices/+/status',
    commandTopicLegacy: str(ctx, 'commandTopicLegacy') ?? 'devices/{slug}/telemetry/command',
    commandTopicJson: str(ctx, 'commandTopicJson') ?? 'devices/{slug}/command',
  };
}
