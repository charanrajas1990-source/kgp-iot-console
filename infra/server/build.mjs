// Builds the server release: dist-server/server.tgz with the API, the receiver, the broker and the server's own files.
// Stops if demo, simulator or development code gets in.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const src = join(root, 'apps', 'api', 'src');
export const OUT = join(here, '..', 'dist-server');

export async function buildServer() {
  const dir = join(OUT, 'files');
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cpSync(join(here, 'files'), dir, { recursive: true });
  for (const [name, entry] of [['server', 'server.ts'], ['broker', 'broker/main.ts'], ['.ca', 'store/supabase-ca.ts']]) {
    const r = await build({
      entryPoints: [join(src, entry)], outfile: join(dir, `${name}.mjs`), bundle: true, platform: 'node', target: 'node24', format: 'esm', minify: true, metafile: true, legalComments: 'none',
      banner: { js: "import { createRequire as __cr } from 'node:module'; import { fileURLToPath as __fp } from 'node:url'; import { dirname as __dn } from 'node:path'; const require = __cr(import.meta.url); const __filename = __fp(import.meta.url); const __dirname = __dn(__filename);" },
      logLevel: 'warning',
    });
    const bad = Object.keys(r.metafile.inputs).filter((i) => /src\/(demo|dev|scripts)\/|sample-|simulator|local-infra|dynalite|embedded-postgres/.test(i));
    if (bad.length) throw new Error(`Development code in the server release:\n  ${bad.join('\n  ')}`);
  }
  const { SUPABASE_CA } = await import(join(dir, '.ca.mjs'));
  rmSync(join(dir, '.ca.mjs'));
  writeFileSync(join(dir, 'supabase-ca.pem'), SUPABASE_CA);
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  const version = `${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '--', 'apps', 'packages', 'infra') ? '-changed' : ''}`;
  writeFileSync(join(dir, 'VERSION'), version);
  const file = join(OUT, 'server.tgz');
  execFileSync('tar', ['--no-xattrs', '-czf', file, '-C', dir, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return { file, dir, version };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const r = await buildServer();
  console.log(`Release ${r.version} ready: ${r.file}`);
}
