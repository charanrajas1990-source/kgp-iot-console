# Deploying to AWS

> **Earlier design, not in use.** The client's scope asks for one server with its own broker: see `docs/SERVER.md`.
> This page describes the alternative with AWS IoT Core and Lambda, which is kept and tested but not deployed.

Nothing in this project deploys by itself. Every step that changes AWS is a command a person runs,
after the `cdk diff` has been shown to and approved by the project owner.

## What the stack creates

One CloudFormation stack, `kgp-console-<stage>` (normally `kgp-console-prod`), in `ap-south-1`.
Everything in it is new and named `kgp-console-prod-…` (IoT rules: `kgp_console_prod_…`, because rule
names cannot contain hyphens). It has termination protection on.

| Part | Resources |
|---|---|
| Data | 5 DynamoDB tables (on-demand, deletion protection, kept if the stack is deleted). Point-in-time backups on `main`, `summaries`, `audit` |
| API | HTTP API → `api` Lambda (the same Fastify app as locally). WebSocket API → `ws` Lambda |
| Devices | 2 IoT rules: `devices/+/telemetry` and `devices/+/status` → `ingest` Lambda. Errors to a log group |
| Timers | EventBridge, every minute → `scheduled` Lambda (command timeouts, offline alerts, roll-up) |
| Web | Private S3 bucket (versioned) behind CloudFront, with security headers and HTTPS only |
| Secrets | One Secrets Manager secret (random, made by AWS) that CloudFront sends to the API |
| Operations | Log groups (30 days), 13 alarms, an SNS topic, a monthly budget |

**It never creates, changes or deletes IoT things, certificates or policies, or any rule it did not
create.** Devices keep connecting exactly as today. A test (`infra/test/stack.test.ts`) fails if the
stack ever contains another IoT resource, a wildcard permission, or an unprefixed name.

The CDK's own bootstrap resources are the only exception to the prefix: the toolkit stack is named
`kgp-console-cdk-toolkit` and its roles and bucket carry the qualifier `kgpconsole`
(for example `cdk-kgpconsole-deploy-role-…`). AWS does not allow renaming those.

## Values you need

| Value | Where it comes from | Context key |
|---|---|---|
| AWS account and region | Client (open question 27). Default `ap-south-1` | `region` |
| IoT data endpoint | `aws iot describe-endpoint --endpoint-type iot:Data-ATS` (read-only) | `iotDataEndpoint` (required) |
| Alarm email | Client (open question 41). Without it alarms have no recipient | `alarmEmail` |
| Monthly budget, USD | Client (open question 42). Default 60 | `monthlyBudgetUsd` |
| Console domain + ACM certificate in **us-east-1** | Client (open question 28). Without it the address is `xxxx.cloudfront.net` | `domainName`, `certificateArn` |
| Email sender, e.g. `KGP Inovation <alerts@kgp…>` | Client (open question 28). Without it email stays off and the app says so | `emailFrom` |
| Log retention, days | Default 30 | `logRetentionDays` |
| Device topics | Default as the firmware generator (open question 1) | `telemetryTopicFilter`, `statusTopicFilter`, `commandTopicLegacy`, `commandTopicJson` |

Pass them with `-c key=value`, or put them in `infra/cdk.context.json` (not committed).

## First deploy

Run from `infra/`, with AWS credentials for the client's account (`AWS_PROFILE=…`).

1. **Build the Lambdas and check the template locally** (no AWS calls):
   ```bash
   node build.mjs && npx cdk synth --quiet -c iotDataEndpoint=xxxx-ats.iot.ap-south-1.amazonaws.com
   ```
2. **Bootstrap the CDK once per account and region** (creates the toolkit stack; needs approval):
   ```bash
   npx cdk bootstrap --qualifier kgpconsole --toolkit-stack-name kgp-console-cdk-toolkit aws://ACCOUNT/ap-south-1
   ```
3. **Show the diff and get approval.** Nothing is changed by this command:
   ```bash
   npx cdk diff -c iotDataEndpoint=… -c alarmEmail=…
   ```
4. **Deploy** (only after approval):
   ```bash
   npx cdk deploy -c iotDataEndpoint=… -c alarmEmail=…
   ```
5. **Upload the web app.** Without `--confirm` it only prints what it would do:
   ```bash
   node deploy-web.mjs --stage prod --confirm
   ```
6. **Create the first Admin** (prints a one-time password once):
   ```bash
   APP_ENV=production DDB_TABLE_PREFIX=kgp-console-prod- REQUIRE_ORIGIN_VERIFY=false AWS_REGION=ap-south-1 pnpm create-admin --email … --name "…"
   ```
7. **Smoke test** (read-only): `node smoke.mjs --stage prod`. It checks HTTPS and security headers,
   app routes, the API through CloudFront, that the API refuses calls that skip CloudFront, and that
   live updates refuse a connection without a ticket.
8. **Confirm the alarm email:** AWS sends a "Subscription confirmation" email to the alarm address.
   Until someone clicks it, alarms and budget warnings go nowhere.
9. **Check a real device:** open its page and watch a reading arrive. The `no-device-messages` alarm
   fires if nothing arrives for 15 minutes.

## Email (when the client gives a domain)

1. In SES (ap-south-1), verify the domain and add the DKIM records it shows to the domain's DNS.
2. Ask AWS to move SES out of the sandbox (otherwise it only sends to verified addresses).
3. Deploy again with `-c emailFrom="KGP Inovation <alerts@domain>"`. The Lambdas may then send only
   from that address.

## Updating

Same as steps 3–5 and 7: `diff`, approval, `deploy`, `deploy-web`, `smoke`. Data is untouched.

## Rolling back

- **Code (API and Lambdas):** check out the previous release tag and run steps 3–4. Lambdas are
  replaced in seconds. Database tables keep their data; no release so far changes stored data in a
  way the previous version cannot read.
- **Web app:** check out the previous tag and run `deploy-web.mjs --confirm`. The bucket also keeps
  every earlier file version for 90 days.
- **Data:** restore a table to a point in time (up to 35 days back) into a new table, check it with
  the restore test, then point the stack at it only with a planned change. Do not delete the live table.
- **The whole stack:** `cdk destroy` is blocked by termination protection, and the tables, the web
  bucket and their data are kept even if the stack is removed.

## Backup restore test

Run once after the first deploy, then every 3 months (open question 43):

```bash
AWS_REGION=ap-south-1 pnpm --filter @kgp/api restore-test --stage prod
```

It restores each backed-up table to a copy named `kgp-console-prod-restoretest-…`, checks the copy
against the live table (the audit log must match entry for entry), writes a report to
`.data/restore-test-prod-<date>.json`, and deletes only the copies it made. It takes 20–60 minutes.
The person running it needs `dynamodb:RestoreTableToPointInTime`, `Scan`, `GetItem`,
`DescribeTable`, `DescribeContinuousBackups` and `DeleteTable` on `kgp-console-prod-*`.

## Permissions of the Lambdas

| Lambda | May |
|---|---|
| `api` | read/write `main`, `ephemeral`; read `telemetry`, `summaries`; **append** to `audit`; publish to `devices/*/command` and `devices/*/telemetry/command` only; send to browsers; read its CloudFront secret and the console address |
| `ingest` | read/write `main`, `ephemeral`, `telemetry`; append to `audit`; send to browsers |
| `scheduled` | read/write `main`, `ephemeral`, `summaries`; read `telemetry`; append to `audit`; send to browsers |
| `ws` | read `main`; read/write `ephemeral`; reply to browsers |

"Append" means `PutItem` and `Query` only: no role can change or delete an audit entry.
With `emailFrom` set, `api`, `ingest` and `scheduled` may send email from that one address.
