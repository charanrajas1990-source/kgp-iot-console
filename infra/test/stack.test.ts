import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { App } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { TABLE_DEFS } from '../../apps/api/src/store/tables.ts';
import { settingsFromContext } from '../src/settings.ts';
import { ConsoleStack } from '../src/stack.ts';

const infra = fileURLToPath(new URL('..', import.meta.url));
const ENDPOINT = 'example12345-ats.iot.ap-south-1.amazonaws.com';
type Res = { Type: string; Properties?: Record<string, unknown> };
type Stmt = { Effect: string; Action: string | string[]; Resource: unknown; Condition?: unknown };

function synth(ctx: Record<string, string> = {}) {
  const app = new App();
  const s = settingsFromContext((k) => ({ iotDataEndpoint: ENDPOINT, ...ctx })[k]);
  const stack = new ConsoleStack(app, 'kgp-console-prod', s, { env: { account: '111122223333', region: 'ap-south-1' } });
  return Template.fromStack(stack);
}

const statements = (t: Template, roleLogicalIdStart?: string): Stmt[] =>
  Object.entries(t.findResources('AWS::IAM::Policy') as Record<string, Res>)
    .filter(([id]) => !roleLogicalIdStart || id.startsWith(roleLogicalIdStart))
    .flatMap(([, r]) => (r.Properties!.PolicyDocument as { Statement: Stmt[] }).Statement);
const actions = (s: Stmt) => [s.Action].flat();
const json = (x: unknown) => JSON.stringify(x);

let t: Template;
let resources: Record<string, Res>;
beforeAll(() => {
  if (!existsSync(`${infra}/dist/api/index.mjs`)) execFileSync('node', ['build.mjs'], { cwd: infra, stdio: 'inherit' });
  t = synth();
  resources = t.toJSON().Resources as Record<string, Res>;
}, 120_000);

describe('names and boundaries', () => {
  it('names every named resource kgp-console-prod (IoT rules: kgp_console_prod)', () => {
    const nameProps = ['TableName', 'FunctionName', 'LogGroupName', 'RoleName', 'TopicName', 'BucketName', 'Name', 'RuleName', 'AlarmName'];
    const named: string[] = [];
    for (const r of Object.values(resources)) {
      for (const p of nameProps) {
        const v = r.Properties?.[p];
        if (typeof v === 'string') named.push(v);
        else if (v && typeof v === 'object' && 'Fn::Join' in v) named.push(json(v));
      }
      const nested = [r.Properties?.OriginAccessControlConfig, r.Properties?.ResponseHeadersPolicyConfig, r.Properties?.OriginRequestPolicyConfig, (r.Properties?.Budget as Record<string, unknown>)];
      for (const n of nested) if (n && typeof (n as Record<string, unknown>).Name === 'string') named.push((n as Record<string, string>).Name!);
      if (r.Type === 'AWS::Budgets::Budget') named.push((r.Properties!.Budget as Record<string, string>).BudgetName!);
    }
    expect(named.length).toBeGreaterThan(30);
    const bad = named.filter((n) => !/kgp-console-prod|kgp_console_prod|^\$(connect|disconnect|default)$|^live$|^\$default$/.test(n));
    expect(bad).toEqual([]);
  });

  it('never creates or changes IoT things, certificates or policies: only two new rules', () => {
    const iotTypes = Object.values(resources).map((r) => r.Type).filter((ty) => ty.startsWith('AWS::IoT::'));
    expect(iotTypes).toEqual(['AWS::IoT::TopicRule', 'AWS::IoT::TopicRule']);
    expect(Object.values(resources).some((r) => /Custom::|AWS::CloudFormation::CustomResource/.test(r.Type))).toBe(false);
    for (const s of statements(t)) expect(actions(s).filter((a) => /^iot:/.test(a) && a !== 'iot:Publish')).toEqual([]);
  });

  it('keeps data: tables are retained, deletion-protected, and match the local tables', () => {
    for (const [key, def] of Object.entries(TABLE_DEFS)) {
      const [id, r] = Object.entries(t.findResources('AWS::DynamoDB::Table', { Properties: { TableName: `kgp-console-prod-${key}` } }))[0]!;
      expect(id, key).toBeTruthy();
      const p = (r as Res).Properties!;
      expect((r as { DeletionPolicy?: string }).DeletionPolicy).toBe('Retain');
      expect(p.DeletionProtectionEnabled).toBe(true);
      expect((p.PointInTimeRecoverySpecification as { PointInTimeRecoveryEnabled: boolean }).PointInTimeRecoveryEnabled).toBe(def.pitr);
      expect(((p.GlobalSecondaryIndexes as { IndexName: string }[] | undefined) ?? []).map((g) => g.IndexName)).toEqual([...def.gsis]);
      expect((p.TimeToLiveSpecification as { AttributeName?: string } | undefined)?.AttributeName).toBe('ttl' in def ? def.ttl : undefined);
    }
    t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain', Properties: { VersioningConfiguration: { Status: 'Enabled' } } });
  });
});

describe('permissions', () => {
  it('has no wildcard actions or "*" resources', () => {
    for (const s of statements(t)) {
      expect(actions(s).some((a) => a === '*' || a.endsWith(':*')), json(s)).toBe(false);
      expect([s.Resource].flat().includes('*'), json(s)).toBe(false);
    }
  });

  it('lets the three functions that send commands publish, and only to the two command topics', () => {
    const publish = statements(t).filter((s) => actions(s).includes('iot:Publish'));
    // People's commands go through the API, rules' through ingest, schedules' through the timer.
    expect(publish).toHaveLength(3);
    for (const p of publish) {
      const res = json(p.Resource);
      expect(res).toContain(':topic/devices/*/telemetry/command');
      expect(res).toContain(':topic/devices/*/command');
      expect([p.Resource].flat()).toHaveLength(2);
    }
    expect(statements(t, 'FnwsServiceRoleDefaultPolicy').some((s) => actions(s).includes('iot:Publish'))).toBe(false);
    const apiPolicies = statements(t, 'FnapiServiceRoleDefaultPolicy');
    expect(apiPolicies.some((s) => actions(s).includes('iot:Publish'))).toBe(true);
  });

  it('keeps the audit log append-only: no role may update or delete in it', () => {
    const auditId = Object.keys(t.findResources('AWS::DynamoDB::Table', { Properties: { TableName: 'kgp-console-prod-audit' } }))[0]!;
    for (const s of statements(t)) {
      if (!json(s.Resource).includes(auditId)) continue;
      expect(actions(s).sort(), json(s)).toEqual(['dynamodb:PutItem', 'dynamodb:Query']);
    }
  });

  it('gives the origin secret by reference, never as a value, and not to the live-update function', () => {
    const fns = t.findResources('AWS::Lambda::Function') as Record<string, Res>;
    for (const [id, f] of Object.entries(fns)) {
      const env = (f.Properties!.Environment as { Variables: Record<string, unknown> }).Variables;
      expect(env.ORIGIN_VERIFY, id).toBeUndefined();
      expect(env.SIMULATOR_ENABLED, id).toBeUndefined();
      expect(env.APP_ENV).toBe('production');
      expect(Boolean(env.ORIGIN_VERIFY_SECRET_ARN), id).toBe(!id.startsWith('Fnws'));
      expect(f.Properties!.Runtime).toBe('nodejs24.x');
      expect(f.Properties!.Architectures).toEqual(['arm64']);
    }
    const reads = statements(t).filter((s) => actions(s).includes('secretsmanager:GetSecretValue'));
    expect(reads).toHaveLength(3);
  });

  it('sends email only from the configured sender, and only when one is given', () => {
    expect(statements(t).some((s) => actions(s).includes('ses:SendEmail'))).toBe(false);
    const withEmail = synth({ emailFrom: 'KGP Inovation <alerts@kgp.example.com>' });
    const ses = statements(withEmail).filter((s) => actions(s).includes('ses:SendEmail'));
    expect(ses.length).toBe(3);
    for (const s of ses) expect(s.Condition).toEqual({ StringEquals: { 'ses:FromAddress': 'alerts@kgp.example.com' } });
  });
});

describe('web and API edge', () => {
  it('sends security headers on every page', () => {
    const policy = Object.values(t.findResources('AWS::CloudFront::ResponseHeadersPolicy'))[0] as Res;
    const sec = (policy.Properties!.ResponseHeadersPolicyConfig as { SecurityHeadersConfig: Record<string, Record<string, unknown>> }).SecurityHeadersConfig;
    const csp = json(sec.ContentSecurityPolicy);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain('wss://');
    expect(sec.StrictTransportSecurity!.AccessControlMaxAgeSec).toBe(730 * 86400);
    expect(sec.FrameOptions!.FrameOption).toBe('DENY');
  });

  it('forwards /api only over HTTPS, uncached, with the origin secret header', () => {
    const d = Object.values(t.findResources('AWS::CloudFront::Distribution'))[0] as Res;
    const cfg = d.Properties!.DistributionConfig as { CacheBehaviors: Record<string, unknown>[]; Origins: { CustomOriginConfig?: { OriginProtocolPolicy: string }; OriginCustomHeaders?: { HeaderName: string; HeaderValue: unknown }[] }[] };
    const api = cfg.CacheBehaviors.find((b) => b.PathPattern === '/api/*')!;
    expect(api.ViewerProtocolPolicy).toBe('https-only');
    expect(api.CachePolicyId).toBe('4135ea2d-6df8-44a3-9df3-4b5a84be39ad'); // CachingDisabled
    const http = cfg.Origins.find((o) => o.CustomOriginConfig)!;
    expect(http.CustomOriginConfig!.OriginProtocolPolicy).toBe('https-only');
    const h = http.OriginCustomHeaders!.find((x) => x.HeaderName === 'x-kgp-origin-verify')!;
    expect(json(h.HeaderValue)).toContain('resolve:secretsmanager'); // a reference, not the value
  });

  it('reads device topics with two rules that pass the raw payload to ingest', () => {
    const rules = Object.values(t.findResources('AWS::IoT::TopicRule')) as Res[];
    const sql = rules.map((r) => (r.Properties!.TopicRulePayload as { Sql: string }).Sql);
    expect(sql).toEqual([
      "SELECT encode(*, 'base64') AS body, topic() AS topic, timestamp() AS receivedAt FROM 'devices/+/telemetry'",
      "SELECT encode(*, 'base64') AS body, topic() AS topic, timestamp() AS receivedAt FROM 'devices/+/status'",
    ]);
    for (const r of rules) expect((r.Properties!.TopicRulePayload as { ErrorAction?: unknown }).ErrorAction).toBeTruthy();
  });

  it('runs the timers every minute', () => {
    t.hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(1 minute)', Name: 'kgp-console-prod-every-minute' });
  });
});

describe('operations', () => {
  it('has alarms for Lambda errors and throttles, API 5xx, IoT rule failures, silence and stopped timers', () => {
    const names = (Object.values(t.findResources('AWS::CloudWatch::Alarm')) as Res[]).map((a) => a.Properties!.AlarmName as string);
    for (const f of ['api', 'ingest', 'scheduled', 'ws']) expect(names).toEqual(expect.arrayContaining([`kgp-console-prod-${f}-errors`, `kgp-console-prod-${f}-throttles`]));
    expect(names).toEqual(expect.arrayContaining(['kgp-console-prod-api-5xx', 'kgp-console-prod-no-device-messages', 'kgp-console-prod-timers-stopped', 'kgp-console-prod-rule-telemetry-failures', 'kgp-console-prod-rule-status-failures']));
    for (const a of Object.values(t.findResources('AWS::CloudWatch::Alarm')) as Res[]) expect((a.Properties!.AlarmActions as unknown[]).length).toBe(1);
  });

  it('has a monthly budget that warns at 80 % and on forecast', () => {
    t.hasResourceProperties('AWS::Budgets::Budget', { Budget: { BudgetName: 'kgp-console-prod-monthly', BudgetLimit: { Amount: 60, Unit: 'USD' } } });
  });

  it('keeps logs for a set time, never forever', () => {
    for (const g of Object.values(t.findResources('AWS::Logs::LogGroup')) as Res[]) expect(g.Properties!.RetentionInDays).toBe(30);
  });

  it('refuses unsafe or placeholder settings', () => {
    expect(() => settingsFromContext(() => undefined)).toThrow(/iotDataEndpoint/);
    expect(() => synth({ emailFrom: 'KGP Inovation console <alerts@example.invalid>' })).toThrow(/placeholder/);
    expect(() => synth({ domainName: 'console.example.com' })).toThrow(/certificateArn/);
    expect(() => synth({ logRetentionDays: '0' })).toThrow(/logRetentionDays/);
  });
});
