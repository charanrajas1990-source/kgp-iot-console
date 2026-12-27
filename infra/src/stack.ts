import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CfnOutput, Duration, RemovalPolicy, Stack, type StackProps,
  aws_apigatewayv2 as apigw,
  aws_apigatewayv2_integrations as integrations,
  aws_budgets as budgets,
  aws_certificatemanager as acm,
  aws_cloudfront as cloudfront,
  aws_cloudfront_origins as origins,
  aws_cloudwatch as cw,
  aws_cloudwatch_actions as cwActions,
  aws_dynamodb as dynamodb,
  aws_events as events,
  aws_events_targets as targets,
  aws_iam as iam,
  aws_iot as iot,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_s3 as s3,
  aws_secretsmanager as secrets,
  aws_sns as sns,
  aws_sns_subscriptions as subs,
  aws_ssm as ssm,
} from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { contentSecurityPolicy, PERMISSIONS_POLICY } from '../../packages/shared/src/csp.ts';

const DIST = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'dist');

export interface ConsoleSettings {
  /** Short environment name; every resource is named kgp-console-<stage>-… */
  stage: string;
  /** From `aws iot describe-endpoint --endpoint-type iot:Data-ATS` (read-only). */
  iotDataEndpoint: string;
  /** Where alarms and budget warnings go (open question). Without it the topic has no subscriber. */
  alarmEmail?: string;
  monthlyBudgetUsd: number;
  logRetentionDays: logs.RetentionDays;
  /** Optional own domain: needs an ACM certificate in us-east-1 for CloudFront. */
  domainName?: string;
  certificateArn?: string;
  /** Sender for alert and password emails, e.g. "KGP Inovation <alerts@kgp.example>". Without it email is off. */
  emailFrom?: string;
  /** Device topics. Must match the firmware (open question 1). */
  telemetryTopicFilter: string;
  statusTopicFilter: string;
  /** Command topic templates, {slug} = device slug. The API may publish only to these. */
  commandTopicLegacy: string;
  commandTopicJson: string;
}

/**
 * Everything the console needs in AWS, in one stack named kgp-console-<stage>.
 * It creates only new resources. It never creates, changes or deletes IoT things, certificates or
 * policies: devices keep connecting with what the client already has. Its two IoT rules only read
 * device topics; commands are published by the API Lambda, limited to the command topics.
 */
export class ConsoleStack extends Stack {
  constructor(scope: Construct, id: string, s: ConsoleSettings, props?: StackProps) {
    super(scope, id, props);
    const prefix = `kgp-console-${s.stage}`;
    const iotName = prefix.replace(/-/g, '_'); // IoT rule names allow letters, digits and _ only

    // ------------------------------------------------------------------ data
    const table = (name: string, o: { gsis: string[]; ttl?: string; pitr: boolean }) => {
      const t = new dynamodb.Table(this, `Table-${name}`, {
        tableName: `${prefix}-${name}`,
        partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
        sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
        billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
        pointInTimeRecoverySpecification: { pointInTimeRecoveryEnabled: o.pitr },
        deletionProtection: true,
        removalPolicy: RemovalPolicy.RETAIN,
        encryption: dynamodb.TableEncryption.AWS_MANAGED,
        ...(o.ttl ? { timeToLiveAttribute: o.ttl } : {}),
      });
      for (const g of o.gsis) {
        t.addGlobalSecondaryIndex({ indexName: g, partitionKey: { name: `${g}PK`, type: dynamodb.AttributeType.STRING }, sortKey: { name: `${g}SK`, type: dynamodb.AttributeType.STRING } });
      }
      return t;
    };
    // Same keys, indexes, TTL and backup settings as apps/api/src/store/tables.ts (checked by a test).
    const main = table('main', { gsis: ['GSI1', 'GSI2'], pitr: true });
    const telemetry = table('telemetry', { gsis: [], ttl: 'ttl', pitr: false });
    const summaries = table('summaries', { gsis: [], pitr: true });
    const audit = table('audit', { gsis: ['GSI1', 'GSI2'], pitr: true });
    const ephemeral = table('ephemeral', { gsis: ['GSI1'], ttl: 'ttl', pitr: false });

    // ------------------------------------------------------------------ settings read at start-up
    const originSecret = new secrets.Secret(this, 'OriginVerify', {
      secretName: `${prefix}/origin-verify`,
      description: 'Random value CloudFront adds to API requests; the API refuses requests without it.',
      generateSecretString: { excludePunctuation: true, passwordLength: 48 },
    });
    const webOriginParamName = `/${prefix}/web-origin`;
    const webOriginParamArn = this.formatArn({ service: 'ssm', resource: 'parameter', resourceName: webOriginParamName.slice(1) });

    // ------------------------------------------------------------------ Lambdas
    const fn = (name: string, o: { memory: number; timeout: Duration; appLog: lambda.ApplicationLogLevel; env?: Record<string, string> }) => {
      const functionName = `${prefix}-${name}`;
      const logGroup = new logs.LogGroup(this, `Logs-${name}`, { logGroupName: `/aws/lambda/${functionName}`, retention: s.logRetentionDays, removalPolicy: RemovalPolicy.DESTROY });
      return new lambda.Function(this, `Fn-${name}`, {
        functionName,
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        handler: 'index.handler',
        code: lambda.Code.fromAsset(join(DIST, name), { exclude: ['inputs.json'] }),
        memorySize: o.memory,
        timeout: o.timeout,
        logGroup,
        loggingFormat: lambda.LoggingFormat.JSON,
        // START/END/REPORT lines for 8 million messages a month would cost more than the Lambdas.
        systemLogLevelV2: lambda.SystemLogLevel.WARN,
        applicationLogLevelV2: o.appLog,
        environment: {
          APP_ENV: 'production',
          DDB_TABLE_PREFIX: `${prefix}-`,
          WEB_ORIGIN_PARAM: webOriginParamName,
          IOT_DATA_ENDPOINT: s.iotDataEndpoint,
          EMAIL_TRANSPORT: s.emailFrom ? 'ses' : 'off',
          ...(s.emailFrom ? { EMAIL_FROM: s.emailFrom } : {}),
          TELEMETRY_TOPIC_FILTER: s.telemetryTopicFilter,
          STATUS_TOPIC_FILTER: s.statusTopicFilter,
          COMMAND_TOPIC_LEGACY: s.commandTopicLegacy,
          COMMAND_TOPIC_JSON: s.commandTopicJson,
          NODE_OPTIONS: '--enable-source-maps',
          ...o.env,
        },
      });
    };

    const wsApi = new apigw.WebSocketApi(this, 'WsApi', { apiName: `${prefix}-live` });
    const wsStage = new apigw.WebSocketStage(this, 'WsStage', { webSocketApi: wsApi, stageName: 'live', autoDeploy: true, throttle: { rateLimit: 50, burstLimit: 100 } });
    const wsOrigin = `wss://${wsApi.apiId}.execute-api.${this.region}.amazonaws.com`;

    const notHttp = { REQUIRE_ORIGIN_VERIFY: 'false', WS_MANAGEMENT_URL: wsStage.callbackUrl };
    // Alerts start here too, and phone notifications are signed with a key made from this secret.
    const alerting = { ...notHttp, ORIGIN_VERIFY_SECRET_ARN: originSecret.secretArn };
    const api = fn('api', { memory: 512, timeout: Duration.seconds(29), appLog: lambda.ApplicationLogLevel.INFO, env: { ORIGIN_VERIFY_SECRET_ARN: originSecret.secretArn, PUBLIC_WS_URL: wsStage.url, WS_MANAGEMENT_URL: wsStage.callbackUrl } });
    const ingest = fn('ingest', { memory: 256, timeout: Duration.seconds(15), appLog: lambda.ApplicationLogLevel.WARN, env: alerting });
    const scheduled = fn('scheduled', { memory: 128, timeout: Duration.seconds(75), appLog: lambda.ApplicationLogLevel.INFO, env: alerting });
    const ws = fn('ws', { memory: 256, timeout: Duration.seconds(10), appLog: lambda.ApplicationLogLevel.WARN, env: notHttp });

    // ------------------------------------------------------------------ permissions (least privilege)
    const appendOnly = (t: dynamodb.Table, f: lambda.Function) => f.addToRolePolicy(new iam.PolicyStatement({
      // The audit log is append-only: no UpdateItem or DeleteItem, for anyone.
      actions: ['dynamodb:PutItem', 'dynamodb:Query'], resources: [t.tableArn, `${t.tableArn}/index/*`],
    }));
    for (const f of [api, ingest, scheduled]) {
      main.grantReadWriteData(f);
      ephemeral.grantReadWriteData(f);
      appendOnly(audit, f);
      wsApi.grantManageConnections(f);
      f.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [webOriginParamArn] }));
    }
    telemetry.grantReadWriteData(ingest);
    telemetry.grantReadData(api);
    // Writes are only the daily deletion of readings past their keeping period.
    telemetry.grantReadWriteData(scheduled);
    summaries.grantReadWriteData(scheduled);
    summaries.grantReadData(api);
    main.grantReadData(ws);
    ephemeral.grantReadWriteData(ws);
    wsApi.grantManageConnections(ws);
    ws.addToRolePolicy(new iam.PolicyStatement({ actions: ['ssm:GetParameter'], resources: [webOriginParamArn] }));
    for (const f of [api, ingest, scheduled]) originSecret.grantRead(f);
    // Commands: people's through the API, rules' from ingest, schedules' from the timer; only to the command topics, never retained (enforced in code: QoS 0, retain false).
    for (const f of [api, ingest, scheduled]) f.addToRolePolicy(new iam.PolicyStatement({
      actions: ['iot:Publish'],
      resources: [s.commandTopicLegacy, s.commandTopicJson].map((t) => this.formatArn({ service: 'iot', resource: 'topic', resourceName: t.replace('{slug}', '*') })),
    }));
    if (s.emailFrom) {
      const address = /<([^>]+)>/.exec(s.emailFrom)?.[1] ?? s.emailFrom;
      const domain = address.split('@')[1]!;
      for (const f of [api, ingest, scheduled]) {
        f.addToRolePolicy(new iam.PolicyStatement({
          actions: ['ses:SendEmail'],
          resources: [this.formatArn({ service: 'ses', resource: 'identity', resourceName: domain })],
          conditions: { StringEquals: { 'ses:FromAddress': address } },
        }));
      }
    }

    // ------------------------------------------------------------------ HTTP API and WebSocket routes
    const httpApi = new apigw.HttpApi(this, 'HttpApi', { apiName: `${prefix}-http`, createDefaultStage: false });
    httpApi.addRoutes({ path: '/api/{proxy+}', methods: [apigw.HttpMethod.ANY], integration: new integrations.HttpLambdaIntegration('ApiIntegration', api) });
    const httpStage = new apigw.HttpStage(this, 'HttpStage', { httpApi, stageName: '$default', autoDeploy: true, throttle: { rateLimit: 50, burstLimit: 100 } });
    const accessLogs = new logs.LogGroup(this, 'Logs-http-access', { logGroupName: `/aws/apigateway/${prefix}-http`, retention: s.logRetentionDays, removalPolicy: RemovalPolicy.DESTROY });
    (httpStage.node.defaultChild as apigw.CfnStage).accessLogSettings = {
      destinationArn: accessLogs.logGroupArn,
      // No query strings or cookies in access logs (tickets and sessions stay out of logs).
      format: JSON.stringify({ time: '$context.requestTime', method: '$context.httpMethod', path: '$context.path', status: '$context.status', ms: '$context.responseLatency', err: '$context.integrationErrorMessage' }),
    };
    const wsIntegration = new integrations.WebSocketLambdaIntegration('WsIntegration', ws);
    wsApi.addRoute('$connect', { integration: wsIntegration });
    wsApi.addRoute('$disconnect', { integration: wsIntegration });
    wsApi.addRoute('$default', { integration: wsIntegration });

    // ------------------------------------------------------------------ web app: S3 + CloudFront
    const webBucket = new s3.Bucket(this, 'WebBucket', {
      bucketName: `${prefix}-web-${this.account}`,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: true, // earlier builds stay available for a rollback
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(90) }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const oac = new cloudfront.S3OriginAccessControl(this, 'WebOac', { originAccessControlName: `${prefix}-web` });

    const headers = new cloudfront.ResponseHeadersPolicy(this, 'Headers', {
      responseHeadersPolicyName: `${prefix}-headers`,
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: contentSecurityPolicy(wsOrigin), override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.SAME_ORIGIN, override: true },
      },
      customHeadersBehavior: { customHeaders: [{ header: 'Permissions-Policy', value: PERMISSIONS_POLICY, override: true }] },
    });
    // Screens like /devices/abc are app routes: serve index.html for paths without a file extension.
    const spa = new cloudfront.Function(this, 'SpaRoutes', {
      functionName: `${prefix}-spa-routes`,
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (r.uri.indexOf('.') === -1) { r.uri = '/index.html'; } return r; }",
      ),
    });
    const apiRequests = new cloudfront.OriginRequestPolicy(this, 'ApiRequests', {
      originRequestPolicyName: `${prefix}-api`,
      headerBehavior: cloudfront.OriginRequestHeaderBehavior.allowList('Origin', 'Content-Type', 'Accept', 'Accept-Language', 'User-Agent', 'X-CSRF-Token', 'CloudFront-Viewer-Address'),
      cookieBehavior: cloudfront.OriginRequestCookieBehavior.all(),
      queryStringBehavior: cloudfront.OriginRequestQueryStringBehavior.all(),
    });
    const ownDomain = s.domainName && s.certificateArn;
    const dist = new cloudfront.Distribution(this, 'Cdn', {
      comment: `${prefix} console`,
      defaultRootObject: 'index.html',
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200, // includes India
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      // TLS 1.2+ needs the console's own domain and certificate; the default cloudfront.net one is fixed by AWS.
      ...(ownDomain ? { domainNames: [s.domainName!], certificate: acm.Certificate.fromCertificateArn(this, 'Cert', s.certificateArn!), minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 } : {}),
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket, { originAccessControl: oac }),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: headers,
        functionAssociations: [{ function: spa, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: {
        '/api/*': {
          origin: new origins.HttpOrigin(`${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`, {
            protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
            customHeaders: { 'x-kgp-origin-verify': originSecret.secretValue.unsafeUnwrap() },
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: apiRequests,
          responseHeadersPolicy: headers,
        },
      },
    });
    const webOrigin = `https://${ownDomain ? s.domainName : dist.distributionDomainName}`;
    new ssm.StringParameter(this, 'WebOrigin', { parameterName: webOriginParamName, stringValue: webOrigin, description: 'Console address, read by the Lambdas at start-up' });

    // ------------------------------------------------------------------ IoT rules (read device topics only)
    const ruleErrors = new logs.LogGroup(this, 'Logs-iot-rule-errors', { logGroupName: `/aws/iot/${prefix}-rule-errors`, retention: s.logRetentionDays, removalPolicy: RemovalPolicy.DESTROY });
    const ruleErrorRole = new iam.Role(this, 'IotRuleErrorRole', { roleName: `${prefix}-iot-rule-errors`, assumedBy: new iam.ServicePrincipal('iot.amazonaws.com') });
    ruleErrors.grantWrite(ruleErrorRole);
    const rules: iot.CfnTopicRule[] = [];
    for (const [key, filter] of [['telemetry', s.telemetryTopicFilter], ['status', s.statusTopicFilter]] as const) {
      // The raw payload, base64, so plain-text ON/OFF and broken messages reach the same parser as locally.
      const rule = new iot.CfnTopicRule(this, `Rule-${key}`, {
        ruleName: `${iotName}_${key}`,
        topicRulePayload: {
          sql: `SELECT encode(*, 'base64') AS body, topic() AS topic, timestamp() AS receivedAt FROM '${filter}'`,
          awsIotSqlVersion: '2016-03-23',
          ruleDisabled: false,
          actions: [{ lambda: { functionArn: ingest.functionArn } }],
          errorAction: { cloudwatchLogs: { logGroupName: ruleErrors.logGroupName, roleArn: ruleErrorRole.roleArn } },
        },
      });
      ingest.addPermission(`Iot-${key}`, { principal: new iam.ServicePrincipal('iot.amazonaws.com'), sourceArn: rule.attrArn, sourceAccount: this.account });
      rules.push(rule);
    }

    // ------------------------------------------------------------------ timers
    new events.Rule(this, 'EveryMinute', {
      ruleName: `${prefix}-every-minute`,
      description: 'Command timeouts, offline alerts and the hourly roll-up',
      schedule: events.Schedule.rate(Duration.minutes(1)),
      targets: [new targets.LambdaFunction(scheduled, { retryAttempts: 0, maxEventAge: Duration.minutes(1) })],
    });

    // ------------------------------------------------------------------ alarms and budget
    const alarmsTopic = new sns.Topic(this, 'Alarms', { topicName: `${prefix}-alarms`, displayName: 'KGP console alarms' });
    if (s.alarmEmail) alarmsTopic.addSubscription(new subs.EmailSubscription(s.alarmEmail));
    alarmsTopic.addToResourcePolicy(new iam.PolicyStatement({
      principals: [new iam.ServicePrincipal('budgets.amazonaws.com')], actions: ['SNS:Publish'], resources: [alarmsTopic.topicArn],
      conditions: { StringEquals: { 'aws:SourceAccount': this.account } },
    }));
    const alarm = (name: string, metric: cw.IMetric, o: { threshold: number; below?: boolean; missing?: cw.TreatMissingData; desc: string }) => {
      const a = new cw.Alarm(this, `Alarm-${name}`, {
        alarmName: `${prefix}-${name}`,
        alarmDescription: o.desc,
        metric,
        threshold: o.threshold,
        evaluationPeriods: 1,
        comparisonOperator: o.below ? cw.ComparisonOperator.LESS_THAN_THRESHOLD : cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: o.missing ?? cw.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(new cwActions.SnsAction(alarmsTopic));
      a.addOkAction(new cwActions.SnsAction(alarmsTopic));
    };
    const five = Duration.minutes(5);
    for (const [name, f] of [['api', api], ['ingest', ingest], ['scheduled', scheduled], ['ws', ws]] as const) {
      alarm(`${name}-errors`, f.metricErrors({ period: five, statistic: 'Sum' }), { threshold: 1, desc: `The ${name} Lambda failed. See /aws/lambda/${f.functionName}.` });
      alarm(`${name}-throttles`, f.metricThrottles({ period: five, statistic: 'Sum' }), { threshold: 1, desc: `The ${name} Lambda was throttled.` });
    }
    alarm('api-5xx', new cw.Metric({ namespace: 'AWS/ApiGateway', metricName: '5xx', dimensionsMap: { ApiId: httpApi.apiId, Stage: '$default' }, period: five, statistic: 'Sum' }), { threshold: 5, desc: 'The API answered with server errors.' });
    for (const rule of rules) {
      alarm(`${rule.ruleName!.replace(/_/g, '-').replace(`${prefix}-`, 'rule-')}-failures`, new cw.Metric({ namespace: 'AWS/IoT', metricName: 'Failure', dimensionsMap: { RuleName: rule.ruleName! }, period: five, statistic: 'Sum' }), { threshold: 1, desc: `IoT rule ${rule.ruleName} could not deliver messages. See ${ruleErrors.logGroupName}.` });
    }
    alarm('no-device-messages', ingest.metricInvocations({ period: Duration.minutes(15), statistic: 'Sum' }), { threshold: 1, below: true, missing: cw.TreatMissingData.BREACHING, desc: 'No device message arrived for 15 minutes. Check IoT Core, the rule and the devices.' });
    alarm('timers-stopped', scheduled.metricInvocations({ period: five, statistic: 'Sum' }), { threshold: 1, below: true, missing: cw.TreatMissingData.BREACHING, desc: 'Command timeouts and offline alerts are not running.' });

    new budgets.CfnBudget(this, 'Budget', {
      budget: { budgetName: `${prefix}-monthly`, budgetType: 'COST', timeUnit: 'MONTHLY', budgetLimit: { amount: s.monthlyBudgetUsd, unit: 'USD' } },
      notificationsWithSubscribers: [
        { notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80, thresholdType: 'PERCENTAGE' }, subscribers: [{ subscriptionType: 'SNS', address: alarmsTopic.topicArn }] },
        { notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100, thresholdType: 'PERCENTAGE' }, subscribers: [{ subscriptionType: 'SNS', address: alarmsTopic.topicArn }] },
      ],
    });

    // ------------------------------------------------------------------ outputs (used by deploy-web and smoke test)
    new CfnOutput(this, 'ConsoleUrl', { value: webOrigin });
    new CfnOutput(this, 'DistributionId', { value: dist.distributionId });
    new CfnOutput(this, 'WebBucketName', { value: webBucket.bucketName });
    new CfnOutput(this, 'HttpApiDirectUrl', { value: httpApi.apiEndpoint, description: 'Must refuse requests (403): only CloudFront may call it' });
    new CfnOutput(this, 'LiveUrl', { value: wsStage.url });
    new CfnOutput(this, 'AlarmsTopicArn', { value: alarmsTopic.topicArn });
  }
}
