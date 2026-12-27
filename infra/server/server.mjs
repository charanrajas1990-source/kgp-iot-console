// The console's own server in AWS, step by step. Every step is a command a person runs; docs/SERVER.md explains them.
//   pnpm --filter @kgp/infra server init|diff|deploy|secrets|link|release|status     (with AWS_PROFILE set)
// Changes in AWS: deploy (after showing the list and asking), secrets, link, release. The others only read.
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const infra = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(infra, 'server.local.json');
const NAME = 'kgp-console-server';
const REGION = 'ap-south-1';
const stop = (m) => { console.error(`\n${m}`); process.exit(1); };
const aws = (args) => {
  const r = spawnSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8' });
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

/** What is wrong with a pasted database address, without repeating any of it. */
export function addressProblem(v) {
  if (!v) return 'nothing was pasted.';
  if (!/^postgres(ql)?:\/\//.test(v)) return 'it must start with postgresql:// (copy the whole address, not only the password).';
  if (/YOUR-PASSWORD/i.test(v)) return 'it still says YOUR-PASSWORD. Put the real database password there.';
  if (/…|\.\.\.|xxxx|yourpassword/i.test(v) || /[^\x21-\x7e\s]/.test(v)) return 'this is the example, or a shortened address. Copy the real one with the copy button in Supabase.';
  if (/\s/.test(v)) return 'there is a space or a line break in it.';
  const m = /^postgres(?:ql)?:\/\/([^:@/]+):(.+)@([^@/:]+):(\d+)\/(.+)$/.exec(v);
  if (!m) return 'a part is missing. It must look like postgresql://name:password@address:6543/postgres.';
  if (/[@/?#[\]:]/.test(m[2])) return 'the password has a special sign (such as @ / ? # :) that must be written in its coded form, for example %40 for @.';
  if (/\.supabase\.com$/.test(m[3]) && m[4] !== '6543') return 'this is not the Transaction pooler address (its number is 6543).';
  if (/^db\..*\.supabase\.co$/.test(m[3])) return 'this is the direct address. Choose Transaction pooler.';
  return '';
}

/** Signs in to the database once, so that only an address that works is saved. Answers what is wrong, without details. */
export async function cannotConnect(db) {
  console.log('Checking it with the database…');
  const { default: pg } = await import(createRequire(join(infra, '..', 'apps', 'api', 'package.json')).resolve('pg'));
  const ca = readFileSync(join(infra, '..', 'apps', 'api', 'src', 'store', 'supabase-ca.ts'), 'utf8').match(/-----BEGIN[\s\S]+?-----END CERTIFICATE-----/g)?.join('\n');
  const url = new URL(db);
  const c = new pg.Client({ host: url.hostname, port: Number(url.port), user: decodeURIComponent(url.username), password: decodeURIComponent(url.password), database: url.pathname.slice(1), ssl: { ca, rejectUnauthorized: true }, connectionTimeoutMillis: 15_000 });
  c.on('error', () => undefined);
  try {
    await c.connect();
    const r = await c.query(`SELECT to_regclass('public."kgp-console-prod-main"') IS NOT NULL AS ok`);
    return r.rows[0].ok ? '' : 'this database works, but it is not the console\'s: its tables are not there. Check that you opened the right project in Supabase.';
  } catch (e) {
    if (e.code === '28P01' || /password/i.test(e.message)) return 'the password is wrong.';
    if (/tenant|user not found/i.test(e.message)) return 'Supabase does not know this project name. Copy the address again.';
    if (e.code === 'ENOTFOUND') return 'there is no such address. Copy it again.';
    return `the database did not answer (${e.code ?? 'no reason given'}).`;
  } finally { await c.end().catch(() => undefined); }
}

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

/**
 * Saves one secret, encrypted. Other programs can read a command line, so the value goes to aws in a file that only
 * this user can open and that is removed at once, also when something fails.
 */
const save = (name, value) => {
  const dir = mkdtempSync(join(tmpdir(), 'kgp-'));
  const gone = () => rmSync(dir, { recursive: true, force: true });
  process.once('exit', gone);
  writeFileSync(join(dir, 'v'), JSON.stringify({ Name: `/${NAME}/${name}`, Value: value, Type: 'SecureString', Overwrite: true }), { mode: 0o600 });
  aws(['ssm', 'put-parameter', '--cli-input-json', `file://${join(dir, 'v')}`]);
  gone();
  console.log(`${name} saved, encrypted, in AWS`);
};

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
    let db;
    for (;;) {
      const typed = await askHidden(s.database ? 'Database password (it stays invisible), then Enter: ' : 'Paste the database address (Supabase, Transaction pooler) and press Enter. It stays invisible: ');
      // With the rest of the address already known, only the password is needed. A whole address works too.
      db = (s.database && typed && !/^["'\s]*postgres(ql)?:\/\//.test(typed) ? `postgresql://${s.database.user}:${encodeURIComponent(typed)}@${s.database.host}:6543/postgres` : typed).replace(/^["'\s]+|["'\s]+$/g, '').replace(/:\[([^\]]*)\]@/, ':$1@');
      const wrong = addressProblem(db) || await cannotConnect(db);
      if (!wrong) break;
      console.log(`Not saved: ${wrong} Try again, or press Ctrl+C to stop.\n`);
    }
    console.log('The database answered: the address and password are right.');
    save('DATABASE_URL', db);
    console.log('\nDone. You can close this tab.');
  },
  /** The secret between the website and the server: made here, saved on both sides, never shown. */
  async link() {
    const s = settings(); account(s);
    const verify = randomBytes(32).toString('hex');
    save('ORIGIN_VERIFY', verify);
    // Another name than on the server: with ORIGIN_VERIFY the API that still runs on Vercel would refuse to start.
    const v = spawnSync('vercel', ['env', 'add', 'API_BACKEND_SECRET', 'production', '--force', '--sensitive'], { cwd: join(infra, '..'), input: verify, encoding: 'utf8' });
    if (v.status !== 0) stop('API_BACKEND_SECRET could not be saved at Vercel. Sign in with "vercel login" and run "link" again.');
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
if (process.argv[1] === fileURLToPath(import.meta.url)) {
const step = steps[process.argv[2]];
if (!step) stop('Which step? init, diff, deploy, secrets, link, release or status');
await step();
}
