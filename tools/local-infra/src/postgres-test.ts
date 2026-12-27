import { createServer } from 'node:net';
import { startPostgres } from './postgres.ts';

const freePort = () => new Promise<number>((ok) => {
  const s = createServer();
  s.listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); });
});

/** Vitest: one PostgreSQL for the whole run; every test file makes its own tables. */
export default async function setup() {
  const pg = await startPostgres({ port: await freePort() });
  process.env.TEST_DATABASE_URL = pg.url;
  return pg.stop;
}
