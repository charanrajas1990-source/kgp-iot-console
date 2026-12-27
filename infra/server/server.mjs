// The console's own server in AWS, step by step. Every step is a command a person runs; docs/SERVER.md explains them.
//   pnpm --filter @kgp/infra server init|diff|deploy|secrets|release|status     (with AWS_PROFILE set)
// Changes in AWS: deploy (after showing the list and asking), secrets, release. The others only read.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const infra = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(infra, 'server.local.json');
const NAME = 'kgp-console-server';
const REGION = 'ap-south-1';
const stop = (m) => { console.error(`\n${m}`); process.exit(1); };
const aws = (args, input) => {
  const r = spawnSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', input });
  if (r.error) stop('The AWS command line tool (aws) is not installed.');
  if (r.status !== 0) stop(`AWS said: ${r.stderr.trim()}`);
  return r.stdout.trim() ? JSON.parse(r.stdout) : {};
};
const ask = async (q) => { const rl = createInterface({ input: process.stdin, output: process.stdout }); const a = (await rl.question(q)).trim(); rl.close(); return a; };
/** Typed or pasted text that does not appear on the screen. */
const askHidden = (q) => new Promise((ok) => {
  if (!process.stdin.isTTY) stop('Run this in a terminal: it asks for a secret.');
  process.stdout.write(q); process.stdin.setRawMode(true); process.stdin.resume(); let s = '';
  const on = (d) => {
    for (const ch of d.toString('utf8').replace(/\x1b\[20[01]~/g, '')) {
      if (ch === '\u0003') { process.stdin.setRawMode(false); process.exit(1); }
      if (ch === '\r' || ch === '\n') { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', on); process.stdout.write('\n'); ok(s.trim()); return; }
      s = ch === '\u007f' ? s.slice(0, -1) : s + ch;
    }
  };
  process.stdin.on('data', on);
});

/** Whose account this is. Stops for the root sign-in, and when the account is not the one chosen at the start. */
function account(saved) {
  const me = aws(['sts', 'get-caller-identity']);
  if (me.Arn.endsWith(':root')) stop('This is the root sign-in of the account. Use an IAM user with its own sign-in instead (docs/SERVER.md).');
  if (saved && me.Account !== saved.account) stop(`Signed in to account ${me.Account}, but this server belongs to ${saved.account}.`);
  console.log(`AWS account ${me.Account}, signed in as ${me.Arn.split('/').pop()}`);
  return me.Account;
}
const settings = () => (existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : stop('Run "init" first.'));
const cdk = (s, ...args) => spawnSync('npx', ['cdk', ...args, '--app', 'npx tsx src/server-app.ts', '-o', 'cdk.out/server'], { cwd: infra, stdio: 'inherit', env: { ...process.env, CDK_DEFAULT_ACCOUNT: s.account, AWS_REGION: REGION } }).status;
const outputs = () => Object.fromEntries(aws(['cloudformation', 'describe-stacks', '--stack-name', NAME]).Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));

const steps = {
  async init() {
    if (existsSync(FILE)) stop(`Already done: ${FILE}`);
    const acc = account();
    if (await ask('Is this the client\'s account? Type yes: ') !== 'yes') stop('Nothing was saved.');
    const apiHost = await ask('Name for the API, for example api.example.in: ');
    const mqttHost = await ask('Name for devices, for example mqtt.example.in (not one that is already in use): ');
    const webOrigin = await ask('Address of the website, https://…: ');
    const alarmEmail = await ask('Email address for alarms (Enter: later): ');
    const monthlyBudgetUsd = Number(await ask('Warn when a month costs more than (US dollars): '));
    const ami = aws(['ssm', 'get-parameter', '--name', '/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-arm64']).Parameter.Value;
    writeFileSync(FILE, `${JSON.stringify({ account: acc, webOrigin, apiHost, mqttHost, alarmEmail, monthlyBudgetUsd, ami }, null, 2)}\n`);
    console.log('Saved. Nothing was created in AWS. Next: diff');
  },
  diff() { const s = settings(); account(s); process.exit(cdk(s, 'diff', '--method=template')); },
  async deploy() {
    const s = settings(); account(s);
    if (cdk(s, 'diff', '--method=template')) stop('The list could not be made.');
    if (await ask('\nCreate or change exactly this in the account? It costs money every month. Type "deploy": ') !== 'deploy') stop('Nothing was changed.');
    if (cdk(s, 'deploy', '--require-approval', 'never')) stop('The deployment failed; CloudFormation undoes what it had begun.');
    const o = outputs();
    console.log(`\nDomain settings to make (type A): ${s.apiHost} and ${s.mqttHost} → ${o.IpAddress}`);
  },
  async secrets() {
    const s = settings(); account(s);
    const db = await askHidden('Database address (Supabase, Transaction pooler). It stays invisible: ');
    if (!/^postgres(ql)?:\/\/[^:@\s]+:[^@\s[\]]+@[^@\s]+:\d+\/\S+$/.test(db)) stop('That is not a complete database address. Nothing was saved.');
    const verify = randomBytes(32).toString('hex');
    for (const [name, value] of [['DATABASE_URL', db], ['ORIGIN_VERIFY', verify]]) {
      // Through standard input, so that the value is never on a command line.
      aws(['ssm', 'put-parameter', '--cli-input-json', 'file:///dev/stdin'], JSON.stringify({ Name: `/${NAME}/${name}`, Value: value, Type: 'SecureString', Overwrite: true }));
      console.log(`${name} saved, encrypted, in AWS`);
    }
    // Another name than on the server: with ORIGIN_VERIFY the API that still runs on Vercel would refuse to start.
    const v = spawnSync('vercel', ['env', 'add', 'API_BACKEND_SECRET', 'production', '--force', '--sensitive'], { cwd: join(infra, '..'), input: verify, encoding: 'utf8' });
    if (v.status !== 0) stop('API_BACKEND_SECRET could not be saved at Vercel. Sign in with "vercel login" and run "secrets" again.');
    console.log('The same value saved at Vercel as API_BACKEND_SECRET. If the server is already in use: run "release", then deploy the website again.');
  },
  async release() {
    const s = settings(); account(s);
    if (execFileSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: infra, encoding: 'utf8' }).trim()) stop('Save (commit) your changes first, so that the release can be found again.');
    const { buildServer } = await import('./build.mjs');
    const r = await buildServer(); const o = outputs();
    aws(['s3api', 'put-object', '--bucket', o.BucketName, '--key', 'release/server.tgz', '--body', r.file, '--metadata', `version=${r.version}`]);
    console.log(`Release ${r.version} uploaded. The server is installing it…`);
    const id = aws(['ssm', 'send-command', '--instance-ids', o.InstanceId, '--document-name', 'AWS-RunShellScript', '--comment', `release ${r.version}`, '--parameters', JSON.stringify({ commands: ['/usr/local/sbin/kgp-release'], executionTimeout: ['900'] })]).Command.CommandId;
    for (let i = 0; i < 190; i++) {
      await sleep(5000);
      const c = aws(['ssm', 'list-command-invocations', '--command-id', id, '--details']).CommandInvocations[0];
      if (!c || ['Pending', 'InProgress', 'Delayed'].includes(c.Status)) continue;
      console.log(c.CommandPlugins.map((p) => p.Output).join('\n').trim());
      if (c.Status !== 'Success') stop('The release was not taken into use (see above).');
      return;
    }
    stop('No answer from the server in 15 minutes.');
  },
  async status() {
    const s = settings(); account(s);
    for (const a of aws(['cloudwatch', 'describe-alarms', '--alarm-name-prefix', NAME]).MetricAlarms) console.log(`${a.StateValue === 'OK' ? 'ok   ' : a.StateValue.padEnd(5)} ${a.AlarmName}`);
    const r = await fetch(`https://${s.apiHost}/api/health`, { signal: AbortSignal.timeout(15_000) }).catch((e) => e);
    console.log(r instanceof Error ? `The API cannot be reached: ${r.cause?.code ?? r.message}` : `API: ${r.status} ${await r.text()}`);
  },
};
const step = steps[process.argv[2]];
if (!step) stop('Which step? init, diff, deploy, secrets, release or status');
await step();
