/**
 * A real PostgreSQL on this computer, without Docker, standing in for Supabase. Development and tests only:
 * it listens on this computer alone and has a fixed, public password.
 */
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';

export async function startPostgres(opts: { port?: number; dir?: string } = {}) {
  const port = opts.port ?? 5432;
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'kgp-pg-'));
  const server = new EmbeddedPostgres({
    databaseDir: dir, port, user: 'postgres', password: 'postgres', persistent: Boolean(opts.dir),
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-c', 'max_connections=200'], onLog: () => {}, onError: () => {},
  });
  if (!existsSync(join(dir, 'PG_VERSION'))) await server.initialise();
  await server.start();
  await server.createDatabase('kgp').catch(() => undefined); // already there after a restart
  return { url: `postgresql://postgres:postgres@127.0.0.1:${port}/kgp`, stop: () => server.stop() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pg = await startPostgres({ port: Number(process.env.PG_PORT ?? 5432), dir: resolve(fileURLToPath(new URL('../../../.data/postgres', import.meta.url))) });
  console.log(`[local-infra] PostgreSQL ${pg.url} (development only)`);
  const stop = async () => { await pg.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
