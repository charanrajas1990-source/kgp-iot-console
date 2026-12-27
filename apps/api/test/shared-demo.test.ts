/** The live demo's set-up: several copies of the function on one PostgreSQL. Runs with `pnpm test:postgres`. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEMO_ACCOUNTS, openSharedDemo, type DemoApp } from '../src/demo/runtime.ts';
import { connectPostgres, type Sql } from '../src/store/postgres.ts';
import { guarded } from './sealed.ts';

const url = process.env.TEST_DATABASE_URL;
const HOST = 'kgp-demo.example.test';
const env = (password: string) => ({ DATABASE_URL: url, DEMO_PASSWORD: password }) as NodeJS.ProcessEnv;
type Copy = DemoApp & { history: Promise<void> };

describe.skipIf(!url)('the demo on one shared PostgreSQL', () => {
  let copies: Copy[] = [];
  let sql: Sql;
  const post = async (c: Copy, path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await c.app.inject({ method: 'POST', url: path, ...(await guarded(c.app, 'POST', path, body, { host: HOST, origin: `https://${HOST}`, ...headers })) });
    await c.settle();
    return r;
  };
  const login = (c: Copy, password: string) => post(c, '/api/auth/login', { email: DEMO_ACCOUNTS[0]!.email, password });

  beforeAll(async () => {
    sql = connectPostgres(url!, { max: 1 });
    copies = await Promise.all([1, 2, 3].map(() => openSharedDemo(env('first-demo-password'), { logger: false })));
    await Promise.all(copies.map((c) => c.history));
  }, 120_000);
  afterAll(async () => { for (const c of copies) { await c.settle(); await c.app.close(); await c.stores.db.sql?.end(); } await sql?.end(); });

  it('three copies starting together fill it once', async () => {
    const n = async (q: string) => Number((await sql.query(q)).rows[0]!.n);
    expect(await n(`SELECT count(*)::int AS n FROM "kgp-console-demo-main" WHERE gsi1pk = 'USERS'`)).toBe(DEMO_ACCOUNTS.length);
    expect(await n(`SELECT count(*)::int AS n FROM "kgp-console-demo-audit" WHERE data->>'action' = 'Demo data written'`)).toBe(1);
    expect(await n('SELECT count(*)::int AS n FROM "kgp-console-demo-summaries"')).toBeGreaterThan(3000);
  });

  it('a password sealed for one copy opens on another, and the sign-in and sign-out hold on all', async () => {
    const [a, b, c] = copies as [Copy, Copy, Copy];
    const key = async (x: Copy) => (await x.app.inject({ method: 'GET', url: '/api/auth/key', headers: { host: HOST } })).json().kid as string;
    expect(await key(a)).toBe(await key(b));
    const r = await login(a, 'first-demo-password');
    expect(r.statusCode, r.body).toBe(200);
    const cookie = r.cookies.map((x) => `${x.name}=${x.value}`).join('; ');
    const me = await b.app.inject({ method: 'GET', url: '/api/auth/me', headers: { host: HOST, cookie } });
    expect(me.statusCode).toBe(200);
    const fleet = (await c.app.inject({ method: 'GET', url: '/api/fleet', headers: { host: HOST, cookie } })).json();
    expect(fleet.devices.filter((d: { connectivity: string }) => d.connectivity === 'online').length).toBeGreaterThan(20);
    expect((await post(b, '/api/auth/logout', {}, { cookie, 'x-csrf-token': me.json().csrfToken })).statusCode).toBeLessThan(300);
    expect((await a.app.inject({ method: 'GET', url: '/api/auth/me', headers: { host: HOST, cookie } })).statusCode).toBe(401);
  });

  it('a new DEMO_PASSWORD replaces the old one without filling the history again', async () => {
    await new Promise((ok) => setTimeout(ok, 1));
    await sql.query(`DELETE FROM "kgp-console-demo-ephemeral" WHERE pk = 'DEMO#LEASE' AND sk = 'seed'`); // as if its 50 s had passed
    const d = await openSharedDemo(env('second-demo-password'), { logger: false });
    copies.push(d);
    expect((await login(d, 'second-demo-password')).statusCode).toBe(200);
    expect((await login(d, 'first-demo-password')).statusCode).toBe(401);
    expect((await sql.query(`SELECT 1 FROM "kgp-console-demo-audit" WHERE data->>'action' = 'Demo data written'`)).rows).toHaveLength(1);
  });
});
