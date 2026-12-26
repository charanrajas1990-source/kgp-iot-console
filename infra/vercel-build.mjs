// Builds the hosted DEMO (simulated data only) for Vercel, in Vercel's prebuilt format:
//   .vercel/output/static            the web app
//   .vercel/output/functions/api.func  the API in demo mode (in-memory database, simulated devices)
//   .vercel/output/config.json       security headers, /api/* to the function, app routes to index.html
//
//   node infra/vercel-build.mjs && vercel deploy --prebuilt
//
// This is not the production setup (that is the AWS stack in infra/src). The demo cannot reach any
// real device, database or email: see apps/api/src/demo/runtime.ts.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { contentSecurityPolicy, PERMISSIONS_POLICY } from '../packages/shared/src/csp.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// DEMO_BACKEND_URL (for example https://kgp-console-demo.onrender.com): Vercel serves only the pages and
// passes every /api request to that one server, so all visitors share one copy of the demo data.
// Unset: the API runs as Vercel Functions, where each copy keeps its own data in memory.
const backend = (process.env.DEMO_BACKEND_URL ?? '').trim().replace(/\/+$/, '');
if (backend && !/^https:\/\/[a-z0-9.-]+$/i.test(backend)) {
  console.error(`DEMO_BACKEND_URL must be a plain https address with no path, got: ${backend}`);
  process.exit(1);
}
const out = join(root, '.vercel', 'output');
rmSync(out, { recursive: true, force: true });

execFileSync('pnpm', ['--filter', '@kgp/web', 'build'], { cwd: root, stdio: 'inherit' });
cpSync(join(root, 'apps', 'web', 'dist'), join(out, 'static'), { recursive: true });

const fn = join(out, 'functions', 'api.func');
let kb = 0;
if (!backend) {
mkdirSync(fn, { recursive: true });
const r = await build({
  entryPoints: [join(root, 'apps', 'api', 'src', 'demo', 'vercel.ts')],
  outfile: join(fn, 'index.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  minify: true,
  metafile: true,
  legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [{
    // dynalite loads its actions with require('./actions/' + name), which a bundler cannot follow.
    // Replace that with one plain require per file in its actions/ and validations/ folders.
    name: 'dynalite-static-requires',
    setup(b) {
      b.onLoad({ filter: /[\\/]dynalite[\\/]index\.js$/ }, (args) => {
        const dir = dirname(args.path);
        const names = (sub) => readdirSync(join(dir, sub)).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3));
        const table = (sub) => `{${names(sub).map((n) => `${JSON.stringify(n)}: () => require('./${sub}/${n}')`).join(',')}}`;
        let code = readFileSync(args.path, 'utf8');
        const before = code;
        code = code.replace("require('./actions/' + action)", `(${table('actions')})[action]()`)
          .replace("require('./validations/' + action)", `(${table('validations')})[action]()`);
        if (code === before) throw new Error('dynalite changed: update the dynalite-static-requires plugin');
        return { contents: code, loader: 'js', resolveDir: dir };
      });
    },
  }, {
    // The database emulator imports `level` (on-disk storage, a native module) but the demo only uses
    // its in-memory storage. Replace it so no native code is needed.
    name: 'no-disk-level',
    setup(b) {
      b.onResolve({ filter: /^level$/ }, () => ({ path: 'level', namespace: 'stub' }));
      b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: "exports.Level = class { constructor() { throw new Error('On-disk storage is not available in the demo'); } };", loader: 'js' }));
    },
  }],
  logLevel: 'warning',
});
const bad = Object.keys(r.metafile.inputs).filter((i) => /aws\/(runtime|publisher|live-push)\.ts$|client-iot-data-plane|client-secrets-manager|mqtt\/bridge/.test(i));
if (bad.length) { console.error(`AWS or broker code in the demo bundle:\n  ${bad.join('\n  ')}`); process.exit(1); }
writeFileSync(join(fn, '.vc-config.json'), JSON.stringify({ runtime: 'nodejs22.x', handler: 'index.mjs', launcherType: 'Nodejs', memory: 2048, maxDuration: 60, regions: ['bom1'] }, null, 2));
writeFileSync(join(fn, 'package.json'), JSON.stringify({ type: 'module' }));
kb = Math.round(r.metafile.outputs[Object.keys(r.metafile.outputs)[0]].bytes / 1024);
}

const pageHeaders = {
  'Content-Security-Policy': contentSecurityPolicy('').trim(),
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
    backend ? { src: '/api(/.*)?', dest: `${backend}/api$1` } : { src: '/api(/.*)?', dest: '/api' },
    { handle: 'filesystem' },
    { src: '/(.*)', dest: '/index.html' },
  ],
}, null, 2));
console.log(backend
  ? `Demo build ready in .vercel/output: pages only, /api goes to ${backend}. Deploy: vercel deploy --prebuilt`
  : `Demo build ready in .vercel/output (function ${kb} KiB). Deploy: vercel deploy --prebuilt`);
