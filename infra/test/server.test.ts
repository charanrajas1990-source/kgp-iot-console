import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { App, LegacyStackSynthesizer } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { beforeAll, describe, expect, it } from 'vitest';
import { NAME, serverSettings, ServerStack } from '../src/server-stack.ts';

const files = fileURLToPath(new URL('../server/files/', import.meta.url));
const good: Record<string, unknown> = { webOrigin: 'https://app.example.in', apiHost: 'api.example.in', mqttHost: 'mqtt.example.in', alarmEmail: 'a@example.in', ami: 'ami-0123456789abcdef0' };
let t: Template;
let all: Record<string, { Type: string; Properties?: Record<string, any> }>;
beforeAll(() => {
  const stack = new ServerStack(new App(), NAME, serverSettings((k) => good[k]), { env: { account: '111122223333', region: 'ap-south-1' }, synthesizer: new LegacyStackSynthesizer() });
  t = Template.fromStack(stack);
  all = t.toJSON().Resources;
});

describe('the server in AWS', () => {
  it('contains only these kinds of resources, and one server', () => {
    const kinds: Record<string, number> = {};
    for (const r of Object.values(all)) kinds[r.Type] = (kinds[r.Type] ?? 0) + 1;
    expect(kinds).toEqual({
      'AWS::EC2::VPC': 1, 'AWS::EC2::Subnet': 1, 'AWS::EC2::RouteTable': 1, 'AWS::EC2::SubnetRouteTableAssociation': 1, 'AWS::EC2::Route': 1, 'AWS::EC2::InternetGateway': 1, 'AWS::EC2::VPCGatewayAttachment': 1,
      'AWS::EC2::SecurityGroup': 1, 'AWS::EC2::Instance': 1, 'AWS::EC2::EIP': 1, 'AWS::EC2::EIPAssociation': 1, 'AWS::IAM::InstanceProfile': 1,
      'AWS::IAM::Role': 2, 'AWS::IAM::Policy': 1, 'AWS::S3::Bucket': 1, 'AWS::S3::BucketPolicy': 1, 'AWS::DLM::LifecyclePolicy': 1,
      'AWS::SNS::Topic': 1, 'AWS::SNS::TopicPolicy': 1, 'AWS::SNS::Subscription': 1, 'AWS::CloudWatch::Alarm': 6, 'AWS::Budgets::Budget': 1,
    });
  });

  it('names everything that has a name kgp-console-server', () => {
    for (const [id, r] of Object.entries(all)) for (const k of ['RoleName', 'BucketName', 'GroupName', 'TopicName', 'AlarmName']) {
      const v = r.Properties?.[k];
      if (typeof v === 'string') expect(v, id).toMatch(/^kgp-console-server/);
    }
  });

  it('opens HTTPS, certificate renewal and encrypted MQTT, and nothing else', () => {
    const [wall] = Object.values(all).filter((r) => r.Type === 'AWS::EC2::SecurityGroup');
    expect(wall!.Properties!.SecurityGroupIngress.map((x: any) => [x.FromPort, x.ToPort, x.IpProtocol])).toEqual([[443, 443, 'tcp'], [80, 80, 'tcp'], [8883, 8883, 'tcp']]);
  });

  it('opens 1883 only when it is asked for, and keeps the console’s own door inside the server', () => {
    const settings: Record<string, unknown> = { ...good, plainMqtt: 'true' };
    const open = Object.values(Template.fromStack(new ServerStack(new App(), 'with-1883', serverSettings((k) => settings[k]), { env: { region: 'ap-south-1' } })).toJSON().Resources as Record<string, any>).find((r) => r.Type === 'AWS::EC2::SecurityGroup');
    expect(open!.Properties.SecurityGroupIngress.map((x: any) => x.FromPort)).toEqual([443, 80, 8883, 1883]);
    const install = readFileSync(new URL('../server/files/install.sh', import.meta.url), 'utf8');
    expect(install).toContain('MQTT_URL=mqtt://127.0.0.1:1884\nBROKER_PLAIN_PORT=1884\nBROKER_OPEN_PORT=1883\n');
  });

  it('encrypts the disk, refuses old metadata calls, and cannot run up processor cost', () => {
    t.hasResourceProperties('AWS::EC2::Instance', {
      ImageId: good.ami, InstanceType: 't4g.small', CreditSpecification: { CPUCredits: 'standard' }, KeyName: Match.absent(),
      MetadataOptions: Match.objectLike({ HttpTokens: 'required', HttpPutResponseHopLimit: 1 }),
      BlockDeviceMappings: [Match.objectLike({ Ebs: Match.objectLike({ Encrypted: true, VolumeSize: 20, VolumeType: 'gp3' }) })],
    });
  });

  it('protects the server, and with it the database, from deletion', () => {
    t.hasResource('AWS::EC2::Instance', { DeletionPolicy: 'Retain', UpdateReplacePolicy: 'Retain', Properties: Match.objectLike({ DisableApiTermination: true }) });
  });

  it('keeps the backup bucket private, and when the stack is removed', () => {
    t.hasResource('AWS::S3::Bucket', { DeletionPolicy: 'Retain', Properties: Match.objectLike({ PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true } }) });
  });

  it('lets the server read its own settings only, and never change its release', () => {
    const [p] = Object.values(all).filter((r) => r.Type === 'AWS::IAM::Policy');
    const list = p!.Properties!.PolicyDocument.Statement as { Sid: string; Effect: string; Action: string | string[]; Resource?: unknown; NotResource?: unknown }[];
    for (const s of list) if (s.Resource === '*') expect(s.Sid).toBe('ReportHealth');
    expect(JSON.stringify(list.find((s) => s.Sid === 'OwnSettings')!.Resource)).toContain('parameter/kgp-console-server/*');
    expect(list.find((s) => s.Sid === 'NoOtherSettings')!.Effect).toBe('Deny');
    expect(list.filter((s) => [s.Action].flat().includes('s3:PutObject')).map((s) => JSON.stringify(s.Resource))).toEqual([expect.stringMatching(/\/database\/\*.*\/readings\/\*/)]);
    expect(list.flatMap((s) => s.Action).join(' ')).not.toMatch(/\*|s3:Delete|iam:/);
  });

  it('sends an alarm when nothing is reported, as when the server is down', () => {
    for (const r of Object.values(all).filter((x) => x.Type === 'AWS::CloudWatch::Alarm')) { expect(r.Properties!.TreatMissingData).toBe('breaching'); expect(r.Properties!.AlarmActions).toHaveLength(1); }
  });

  it('has no secret in the start script, and fits the size limit', () => {
    const [s] = Object.values(all).filter((r) => r.Type === 'AWS::EC2::Instance');
    const text = JSON.stringify(s!.Properties!.UserData);
    expect(text.length).toBeLessThan(16_000);
    expect(text).not.toMatch(/postgres(ql)?:\/\/|ORIGIN_VERIFY=/);
    expect(text).toContain('API_HOST=api.example.in');
  });

  it('works without an alarm email, which can be added later', () => {
    const later = Template.fromStack(new ServerStack(new App(), NAME, serverSettings((k) => ({ ...good, alarmEmail: undefined })[k]), { env: { account: '111122223333', region: 'ap-south-1' }, synthesizer: new LegacyStackSynthesizer() }));
    later.resourceCountIs('AWS::SNS::Subscription', 0);
    later.resourceCountIs('AWS::CloudWatch::Alarm', 6);
  });

  it('refuses settings that are missing, or that could change the start script', () => {
    for (const bad of <Record<string, unknown>[]>[{ alarmEmail: 'nobody' }, { ami: undefined }, { apiHost: 'api.example.in\nX' }, { apiHost: 'x;y.in' }, { webOrigin: 'http://app.example.in' }, { monthlyBudgetUsd: 'lots' }, { instanceType: 'm7g.16xlarge' }]) {
      expect(() => serverSettings((k) => ({ ...good, ...bad })[k])).toThrow();
    }
  });
});

describe('the server\'s own files', () => {
  it('are scripts without mistakes in their grammar', () => {
    for (const f of [...readdirSync(files).filter((x) => x.endsWith('.sh')).map((x) => files + x), `${files}../first-boot.sh`]) execFileSync('bash', ['-n', f]);
  });
  it('installs the same release again without linking it to itself', () => {
    const dir = mkdtempSync(`${tmpdir()}/kgp-install-`);
    mkdirSync(`${dir}/release-1`);
    const head = readFileSync(`${files}install.sh`, 'utf8').split('\n. /etc/kgp/site.env')[0]!;
    writeFileSync(`${dir}/release-1/install.sh`, `${head}\necho "$new"\n`);
    symlinkSync(`${dir}/release-1`, `${dir}/current`);
    expect(execFileSync('bash', [`${dir}/current/install.sh`], { encoding: 'utf8' }).trim()).toMatch(/\/release-1$/);
  });
  it('gives every program only what it needs', () => {
    for (const f of ['kgp-api', 'kgp-broker', 'kgp-caddy', 'kgp-db']) {
      const u = readFileSync(`${files}${f}.service`, 'utf8');
      expect(u).toContain('--cap-drop ALL'); expect(u).toContain('no-new-privileges'); expect(u).toContain('Restart=always');
      expect(u).not.toMatch(/--privileged|docker\.sock/);
      if (f !== 'kgp-caddy') expect(u).toMatch(/--user (1000:1000|70:70) --read-only/);
      if (f === 'kgp-db') expect(u).toContain('listen_addresses=127.0.0.1');
    }
  });
});
