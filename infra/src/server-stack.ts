/**
 * The one server of client scope 14: broker, data receiver and API on a single machine in Mumbai. The website stays on
 * Vercel and the database on Supabase. Everything here is new and named kgp-console-server…; nothing existing is touched.
 */
import { readFileSync } from 'node:fs';
import {
  aws_budgets as budgets, aws_cloudwatch as cw, aws_cloudwatch_actions as actions, aws_dlm as dlm, aws_ec2 as ec2, aws_iam as iam, aws_s3 as s3, aws_sns as sns, aws_sns_subscriptions as subs,
  CfnOutput, Duration, RemovalPolicy, Stack, Tags, type StackProps,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';

export interface ServerSettings {
  /** The website people open. */
  webOrigin: string;
  /** Other addresses the same website is opened from, comma-separated. */
  extraWebOrigins?: string;
  apiHost: string;
  mqttHost: string;
  /** Who gets alarms. Empty: not known yet; the alarms then show only in AWS. */
  alarmEmail: string;
  monthlyBudgetUsd: number;
  instanceType: string;
  /** The database runs on this server instead of Supabase (docs/SERVER.md). */
  databaseOnServer?: boolean;
  /** Port 1883 open to devices, without encryption. */
  plainMqtt?: boolean;
  /** Amazon Linux 2023 for arm64, looked up once by `server.mjs init`. */
  ami: string;
}

export const NAME = 'kgp-console-server';
export const PARAMS = `/${NAME}`;

export function serverSettings(ctx: (k: string) => unknown): ServerSettings {
  const need = (k: string, re: RegExp, what: string) => {
    const v = String(ctx(k) ?? '');
    if (!re.test(v)) throw new Error(`Pass -c ${k}=… (${what})`);
    return v;
  };
  const host = /^(?=.{4,63}$)[a-z0-9-]+(\.[a-z0-9-]+)+$/; // 63: longer names do not fit the devices' library
  const budget = Number(ctx('monthlyBudgetUsd') ?? 25);
  if (!(budget > 0 && budget < 1000)) throw new Error('monthlyBudgetUsd must be a number of US dollars');
  return {
    webOrigin: need('webOrigin', /^https:\/\/[a-z0-9.-]+$/, 'address of the website, https://app.example.in'),
    ...(ctx('extraWebOrigins') ? { extraWebOrigins: need('extraWebOrigins', /^https:\/\/[a-z0-9.-]+(,https:\/\/[a-z0-9.-]+)*$/, 'other addresses of the website') } : {}),
    ...(String(ctx('databaseOnServer') ?? '') === 'true' ? { databaseOnServer: true } : {}),
    ...(String(ctx('plainMqtt') ?? '') === 'true' ? { plainMqtt: true } : {}),
    apiHost: need('apiHost', host, 'name for the API, api.example.in'),
    mqttHost: need('mqttHost', host, 'name for devices, mqtt.example.in'),
    alarmEmail: need('alarmEmail', /^$|^[^@\s"'\\]+@[^@\s"'\\]+\.[^@\s"'\\]+$/, 'who gets alarms'),
    monthlyBudgetUsd: budget,
    ami: need('ami', /^ami-[0-9a-f]{8,17}$/, 'Amazon Linux 2023 image'),
    instanceType: ctx('instanceType') === undefined ? 't4g.small' : need('instanceType', /^t4g\.(small|medium|large)$/, 't4g.small, t4g.medium or t4g.large'),
  };
}

export class ServerStack extends Stack {
  constructor(scope: Construct, id: string, s: ServerSettings, props: StackProps) {
    super(scope, id, props);

    // ---------- network: one public subnet, no paid gateway
    const vpc = new ec2.Vpc(this, 'Net', {
      vpcName: NAME, ipAddresses: ec2.IpAddresses.cidr('10.40.0.0/24'), maxAzs: 1, natGateways: 0, restrictDefaultSecurityGroup: false,
      subnetConfiguration: [{ name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 26 }],
    });
    const wall = new ec2.SecurityGroup(this, 'Firewall', { vpc, securityGroupName: NAME, description: 'HTTPS for the website, encrypted MQTT for devices. No SSH.' });
    wall.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(443), 'HTTPS');
    wall.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(80), 'Certificate renewal, and redirect to HTTPS');
    wall.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8883), 'Devices, encrypted MQTT');
    // The client asked for it (28 December 2026): devices whose software cannot encrypt. A password is still needed.
    if (s.plainMqtt) wall.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(1883), 'Devices, MQTT without encryption');

    // ---------- releases and nightly database copies
    const bucket = new s3.Bucket(this, 'Files', {
      bucketName: `${NAME}-${this.account}`, encryption: s3.BucketEncryption.S3_MANAGED, blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL, enforceSSL: true, versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        { id: 'database-35-days', prefix: 'database/', expiration: Duration.days(35), noncurrentVersionExpiration: Duration.days(7) },
        { id: 'old-releases-90-days', prefix: 'release/', noncurrentVersionExpiration: Duration.days(90) },
        // readings/ has no end date: these files are what stays when the console deletes old detailed readings.
        { id: 'unfinished', abortIncompleteMultipartUploadAfter: Duration.days(2) },
      ],
    });

    // ---------- what the server itself may do
    const role = new iam.Role(this, 'Role', {
      roleName: NAME, assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      // Session Manager: a console session without an open SSH port or a key file.
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],
    });
    role.addToPolicy(new iam.PolicyStatement({ sid: 'OwnSettings', actions: ['ssm:GetParameter'], resources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: `${NAME}/*` })] }));
    // The managed policy above allows reading every parameter in the account; this server may read only its own.
    role.addToPolicy(new iam.PolicyStatement({ sid: 'NoOtherSettings', effect: iam.Effect.DENY, actions: ['ssm:GetParameter', 'ssm:GetParameters', 'ssm:GetParametersByPath'], notResources: [this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: `${NAME}/*` })] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: 'ReadRelease', actions: ['s3:GetObject'], resources: [bucket.arnForObjects('release/*')] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: 'WriteCopies', actions: ['s3:PutObject', 's3:GetObject'], resources: [bucket.arnForObjects('database/*'), bucket.arnForObjects('readings/*')] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: 'FindFiles', actions: ['s3:ListBucket'], resources: [bucket.bucketArn] }));
    role.addToPolicy(new iam.PolicyStatement({ sid: 'ReportHealth', actions: ['cloudwatch:PutMetricData'], resources: ['*'], conditions: { StringEquals: { 'cloudwatch:namespace': NAME } } }));

    // ---------- the server
    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      'install -d -m 0700 /etc/kgp',
      `cat > /etc/kgp/site.env <<'X'\nREGION=${this.region}\nBUCKET=${bucket.bucketName}\nPARAMS=${PARAMS}\nNAMESPACE=${NAME}\nWEB_ORIGIN=${s.webOrigin}\n${s.extraWebOrigins ? `EXTRA_WEB_ORIGINS=${s.extraWebOrigins}\n` : ''}API_HOST=${s.apiHost}\nMQTT_HOST=${s.mqttHost}\n${s.databaseOnServer ? 'DATABASE=server\n' : ''}X`,
      readFileSync(new URL('../server/first-boot.sh', import.meta.url), 'utf8').replace(/^#!.*\n/, ''),
    );
    const server = new ec2.Instance(this, 'Server', {
      vpc, vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC }, securityGroup: wall, role, userData, instanceName: NAME,
      instanceType: new ec2.InstanceType(s.instanceType),
      // A fixed image: with "the latest", a small later change could silently replace the whole server.
      machineImage: ec2.MachineImage.genericLinux({ 'ap-south-1': s.ami }),
      httpTokens: ec2.HttpTokens.REQUIRED, httpPutResponseHopLimit: 1,
      // Never a surprise bill for processor use: at the limit the server slows down instead.
      creditSpecification: ec2.CpuCredits.STANDARD,
      blockDevices: [{ deviceName: '/dev/xvda', volume: ec2.BlockDeviceVolume.ebs(20, { encrypted: true, volumeType: ec2.EbsDeviceVolumeType.GP3, deleteOnTermination: true }) }],
      propagateTagsToVolumeOnCreation: true,
    });
    // The database can live on this disk: neither a person nor a change of this definition may delete the server by accident.
    (server.node.defaultChild as ec2.CfnInstance).disableApiTermination = true;
    server.applyRemovalPolicy(RemovalPolicy.RETAIN);
    server.node.addDependency(role);
    Tags.of(server).add('Backup', NAME);
    const ip = new ec2.CfnEIP(this, 'Address', { domain: 'vpc', tags: [{ key: 'Name', value: NAME }] });
    new ec2.CfnEIPAssociation(this, 'AddressLink', { allocationId: ip.attrAllocationId, instanceId: server.instanceId });

    // ---------- daily copy of the whole server, 7 kept
    const dlmRole = new iam.Role(this, 'SnapshotRole', {
      roleName: `${NAME}-snapshots`, assumedBy: new iam.ServicePrincipal('dlm.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSDataLifecycleManagerServiceRole')],
    });
    new dlm.CfnLifecyclePolicy(this, 'Snapshots', {
      description: `${NAME} daily server copy`, state: 'ENABLED', executionRoleArn: dlmRole.roleArn,
      policyDetails: {
        resourceTypes: ['INSTANCE'], targetTags: [{ key: 'Backup', value: NAME }],
        schedules: [{ name: 'daily', createRule: { interval: 24, intervalUnit: 'HOURS', times: ['21:30'] }, retainRule: { count: 7 }, copyTags: true, tagsToAdd: [{ key: 'Name', value: `${NAME}-daily` }] }],
      },
    });

    // ---------- alarms by email
    const topic = new sns.Topic(this, 'Alarms', { topicName: `${NAME}-alarms`, enforceSSL: true });
    if (s.alarmEmail) topic.addSubscription(new subs.EmailSubscription(s.alarmEmail));
    const alarm = (name: string, what: string, o: { statistic?: string; period?: Duration; periods?: number; above?: number } = {}) => {
      const a = new cw.Alarm(this, `Alarm${name}`, {
        alarmName: `${NAME}-${name.toLowerCase()}`, alarmDescription: what,
        metric: new cw.Metric({ namespace: NAME, metricName: name, statistic: o.statistic ?? 'Minimum', period: o.period ?? Duration.minutes(1) }),
        threshold: o.above ?? 1, comparisonOperator: o.above ? cw.ComparisonOperator.GREATER_THAN_THRESHOLD : cw.ComparisonOperator.LESS_THAN_THRESHOLD,
        evaluationPeriods: o.periods ?? 3, treatMissingData: cw.TreatMissingData.BREACHING,
      });
      a.addAlarmAction(new actions.SnsAction(topic)); a.addOkAction(new actions.SnsAction(topic));
    };
    alarm('Api', 'The API does not answer. The website shows no data. Also sent when the whole server is down.');
    alarm('Broker', 'Devices cannot connect: the broker or its certificate has a problem.');
    alarm('Receiver', 'Readings are not being received from the broker.');
    alarm('Database', 'The server cannot reach the database (Supabase).', { periods: 5 });
    alarm('DiskUsed', 'The server disk is more than 85 % full.', { above: 85, periods: 15 });
    alarm('Backup', 'No good copy of the database was made in the last day.', { statistic: 'Maximum', period: Duration.days(1), periods: 1 });

    new budgets.CfnBudget(this, 'Budget', {
      budget: { budgetName: `${NAME}-monthly`, budgetType: 'COST', timeUnit: 'MONTHLY', budgetLimit: { amount: s.monthlyBudgetUsd, unit: 'USD' } },
      notificationsWithSubscribers: !s.alarmEmail ? [] : ([['ACTUAL', 80], ['FORECASTED', 100]] as const).map(([notificationType, threshold]) => ({
        notification: { notificationType, threshold, comparisonOperator: 'GREATER_THAN', thresholdType: 'PERCENTAGE' }, subscribers: [{ subscriptionType: 'EMAIL', address: s.alarmEmail }],
      })),
    });

    new CfnOutput(this, 'IpAddress', { value: ip.attrPublicIp, description: `Point ${s.apiHost} and ${s.mqttHost} here (A records)` });
    new CfnOutput(this, 'InstanceId', { value: server.instanceId });
    new CfnOutput(this, 'BucketName', { value: bucket.bucketName });
  }
}
