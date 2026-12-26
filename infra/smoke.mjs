// Read-only checks after a deploy. Changes nothing; signs in as nobody.
//
//   node smoke.mjs --stage prod
//
// Exit code 0 only if every check passes.
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const stage = args[args.indexOf('--stage') + 1] ?? 'prod';
const stack = `kgp-console-${stage}`;
const out = Object.fromEntries(JSON.parse(execFileSync('aws', ['cloudformation', 'describe-stacks', '--stack-name', stack, '--output', 'json'], { encoding: 'utf8' })).Stacks[0].Outputs.map((o) => [o.OutputKey, o.OutputValue]));
const site = out.ConsoleUrl;

let failed = 0;
async function check(name, fn) {
  try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}: ${e.message}`); }
}
const expectEq = (got, want, what) => { if (got !== want) throw new Error(`${what}: got ${got}, expected ${want}`); };

await check('the console page loads over HTTPS with security headers', async () => {
  const r = await fetch(`${site}/`);
  expectEq(r.status, 200, 'status');
  const csp = r.headers.get('content-security-policy') ?? '';
  if (!csp.includes("frame-ancestors 'none'")) throw new Error('Content-Security-Policy missing');
  if (!(r.headers.get('strict-transport-security') ?? '').includes('max-age=')) throw new Error('HSTS missing');
  expectEq(r.headers.get('x-frame-options'), 'DENY', 'X-Frame-Options');
});
await check('http:// redirects to https://', async () => {
  const r = await fetch(site.replace('https://', 'http://') + '/', { redirect: 'manual' });
  if (![301, 302, 307, 308].includes(r.status)) throw new Error(`status ${r.status}`);
});
await check('app routes such as /devices/x serve the app', async () => {
  const r = await fetch(`${site}/devices/smoke-test`);
  expectEq(r.status, 200, 'status');
  if (!(r.headers.get('content-type') ?? '').includes('text/html')) throw new Error('not HTML');
});
await check('the API answers through CloudFront', async () => {
  const r = await fetch(`${site}/api/health`);
  expectEq(r.status, 200, 'status');
  expectEq((await r.json()).ok, true, 'body.ok');
});
await check('the API asks for sign-in (JSON, not a web page)', async () => {
  const r = await fetch(`${site}/api/auth/me`);
  expectEq(r.status, 401, 'status');
  expectEq((await r.json()).code, 'NOT_SIGNED_IN', 'code');
});
await check('the API refuses calls that skip CloudFront', async () => {
  const r = await fetch(`${out.HttpApiDirectUrl}/api/health`);
  expectEq(r.status, 403, 'status');
});
await check('live updates refuse a connection without a ticket', async () => {
  const ok = await new Promise((resolve) => {
    const ws = new WebSocket(out.LiveUrl);
    const t = setTimeout(() => { ws.close(); resolve(false); }, 10_000);
    ws.onopen = () => { clearTimeout(t); ws.close(); resolve(false); };
    ws.onerror = () => { clearTimeout(t); resolve(true); };
  });
  if (!ok) throw new Error('the connection was accepted');
});

console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
process.exit(failed ? 1 : 0);
