// Uploads the web app to the console's S3 bucket and refreshes CloudFront.
// Changes AWS, so it does nothing without --confirm. Needs the AWS CLI and credentials.
//
//   node deploy-web.mjs --stage prod            (shows what it would do)
//   node deploy-web.mjs --stage prod --confirm  (does it)
//
// Hashed files under /assets are cached for a year; index.html, the service worker and the manifest
// are always re-checked, so a new version reaches phones at their next visit. Old files are kept
// (an open page may still need them) and the bucket keeps earlier versions for a rollback.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const stage = args[args.indexOf('--stage') + 1] ?? 'prod';
const confirm = args.includes('--confirm');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const stack = `kgp-console-${stage}`;

const aws = (...a) => execFileSync('aws', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const outputs = Object.fromEntries(JSON.parse(aws('cloudformation', 'describe-stacks', '--stack-name', stack, '--output', 'json')).Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
const bucket = outputs.WebBucketName;
const dist = outputs.DistributionId;
if (!bucket?.startsWith(`${stack}-web-`)) throw new Error(`Unexpected bucket name ${bucket}`);

const steps = [
  ['pnpm', ['--filter', '@kgp/web', 'build']],
  ['aws', ['s3', 'sync', join(root, 'apps/web/dist/assets'), `s3://${bucket}/assets`, '--cache-control', 'public,max-age=31536000,immutable']],
  ['aws', ['s3', 'sync', join(root, 'apps/web/dist'), `s3://${bucket}`, '--exclude', 'assets/*', '--cache-control', 'no-cache']],
  ['aws', ['cloudfront', 'create-invalidation', '--distribution-id', dist, '--paths', '/index.html', '/sw.js', '/manifest.webmanifest', '/']],
];
for (const [cmd, a] of steps) {
  console.log(`${confirm ? 'Running' : 'Would run'}: ${cmd} ${a.join(' ')}`);
  if (confirm) execFileSync(cmd, a, { stdio: 'inherit', cwd: root });
}
if (!confirm) console.log('\nNothing changed. Add --confirm to upload.');
else console.log(`\nUploaded. Console: ${outputs.ConsoleUrl}`);
