// Bundles the four Lambda handlers from apps/api/src/aws into infra/dist/<name>/index.mjs.
// Fails if development-only code (simulator, local broker, sample fleet, seed scripts) ends up inside.
import { build } from 'esbuild';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '..', 'apps', 'api', 'src', 'aws');
const out = join(here, 'dist');
const handlers = ['api', 'ws', 'ingest', 'scheduled'];
const forbidden = [/tools\/simulator/, /local-infra/, /sample-fleet/, /src\/scripts\//, /mqtt\/bridge\.ts$/];

rmSync(out, { recursive: true, force: true });
for (const name of handlers) {
  const dir = join(out, name);
  mkdirSync(dir, { recursive: true });
  const r = await build({
    entryPoints: [join(src, `${name}.ts`)],
    outfile: join(dir, 'index.mjs'),
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    sourcemap: 'linked',
    minify: true,
    metafile: true,
    legalComments: 'none',
    // Some dependencies are CommonJS and call require(); give them one inside the ES module.
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: 'warning',
  });
  const inputs = Object.keys(r.metafile.inputs);
  const bad = inputs.filter((i) => forbidden.some((f) => f.test(i)) || /node_modules\/(\.pnpm\/)?mqtt[@/]/.test(i));
  if (bad.length) {
    console.error(`${name}: development-only code in the production bundle:\n  ${bad.join('\n  ')}`);
    process.exit(1);
  }
  writeFileSync(join(dir, 'inputs.json'), JSON.stringify(inputs, null, 1));
  const bytes = r.metafile.outputs[Object.keys(r.metafile.outputs).find((k) => k.endsWith('.mjs'))].bytes;
  console.log(`${name}: ${(bytes / 1024).toFixed(0)} KiB, ${inputs.length} files`);
}
