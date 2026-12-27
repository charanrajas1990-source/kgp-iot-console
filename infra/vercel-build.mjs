// Builds the console for Vercel, in Vercel's prebuilt format:
//   .vercel/output/static              the web app
//   .vercel/output/functions/api.func  the API: the real console on PostgreSQL (apps/api/src/hosted), in Mumbai
//   .vercel/output/config.json         security headers, /api/* to the function, app routes to index.html
//
// Settings on Vercel: DATABASE_URL (see README). No demo and no simulated device is in this build; it stops
// if any such code gets in.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { contentSecurityPolicy, PERMISSIONS_POLICY } from '../packages/shared/src/csp.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// DEMO_BACKEND_URL: until the real database is connected, Vercel serves only the pages and passes /api to
// the demo server on Render. Remove the setting to run the real console.
const backend = (process.env.DEMO_BACKEND_URL ?? '').trim().replace(/\/+$/, '');
if (backend && !/^https:\/\/[a-z0-9.-]+$/i.test(backend)) {
  console.error(`DEMO_BACKEND_URL must be a plain https address with no path, got: ${backend}`);
  process.exit(1);
}
// API_BACKEND_URL: the console's own server (docs/SERVER.md), https://api.… Vercel then serves the pages and passes
// /api to it with a secret (API_BACKEND_SECRET; ORIGIN_VERIFY on the server), without which the server refuses. Remove the setting to go back.
const server = (process.env.API_BACKEND_URL ?? '').trim().replace(/\/+$/, '');
const secret = (process.env.API_BACKEND_SECRET ?? '').trim();
if (server && (!/^https:\/\/[a-z0-9.-]+$/i.test(server) || !/^[\w-]{32,}$/.test(secret) || backend)) {
  console.error('API_BACKEND_URL needs a plain https address with no path, API_BACKEND_SECRET next to it, and no DEMO_BACKEND_URL. The site stays as it was.');
  process.exit(1);
}
const remote = backend || server;
// Without this check a missing setting would replace a working site with one that cannot start.
if (!remote && process.env.VERCEL_ENV === 'production' && !process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set on Vercel. Add it (README, "The real console") and deploy again. The site stays as it was.');
  process.exit(1);
}
const out = join(root, '.vercel', 'output');
rmSync(out, { recursive: true, force: true });

execFileSync('pnpm', ['--filter', '@kgp/web', 'build'], { cwd: root, stdio: 'inherit' });
cpSync(join(root, 'apps', 'web', 'dist'), join(out, 'static'), { recursive: true });

const fn = join(out, 'functions', 'api.func');
let kb = 0;
if (!remote) {
mkdirSync(fn, { recursive: true });
const r = await build({
  entryPoints: [join(root, 'apps', 'api', 'src', 'hosted', 'vercel.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  metafile: true,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'warning',
});
const bad = Object.keys(r.metafile.inputs).filter((i) => /src\/demo\/|sample-|simulator|local-infra|dynalite|aws\/(runtime|publisher|live-push)\.ts$|client-iot-data-plane|client-secrets-manager|mqtt\/bridge|aedes|src\/broker\//.test(i));
if (bad.length) { console.error(`Demo, simulator or AWS code in the real console's build:\n  ${bad.join('\n  ')}`); process.exit(1); }
writeFileSync(join(fn, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', memory: 2048, maxDuration: 60, regions: ['bom1'] }, null, 2));
writeFileSync(join(fn, 'package.json'), JSON.stringify({ type: 'module' }));
kb = Math.round(r.metafile.outputs[Object.keys(r.metafile.outputs)[0]].bytes / 1024);
}

const pageHeaders = {
  'Content-Security-Policy': contentSecurityPolicy(server && server.replace('https:', 'wss:')).trim(),
  'Permissions-Policy': PERMISSIONS_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=63072000',
  'X-Robots-Tag': 'noindex',
};
writeFileSync(join(out, 'config.json'), JSON.stringify({
  version: 3,
  routes: [
    { src: '/(.*)', headers: pageHeaders, continue: true },
    { src: '/(sw\\.js|index\\.html|manifest\\.webmanifest)', headers: { 'Cache-Control': 'no-cache' }, continue: true },
    { src: '/assets/(.*)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
    remote ? { src: '/api(/.*)?', dest: `${remote}/api$1`, ...(server ? { transforms: [{ type: 'request.headers', op: 'set', target: { key: 'x-kgp-origin-verify' }, args: secret }] } : {}) } : { src: '/api(/.*)?', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/(.*)', dest: '/index.html' },
  ],
}, null, 2));
console.log(remote
  ? `Build ready in .vercel/output: pages only, /api goes to ${remote}. Deploy: vercel deploy --prebuilt`
  : `Build ready in .vercel/output: the real console (function ${kb} KiB). Deploy: vercel deploy --prebuilt`);
