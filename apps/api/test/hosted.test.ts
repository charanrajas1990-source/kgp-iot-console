/** The real console as it runs on Vercel: several copies on one PostgreSQL. The database part runs with `pnpm test:postgres`. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { createAdmin } from '../src/domain/first-admin.ts';
import { buildHostedApp, hostedConfig, type HostedApp } from '../src/hosted/runtime.ts';
import { withPassword } from '../src/scripts/database-address.ts';
import { connectPostgres, type Sql } from '../src/store/postgres.ts';
import { ensureTables } from '../src/store/tables.ts';
import { guarded } from './sealed.ts';

const url = process.env.TEST_DATABASE_URL;
const HOST = 'console.example.test';
const env = (extra: Record<string, string> = {}) => ({ DATABASE_URL: url ?? 'postgresql://u:p@db.example.test/x', VERCEL_PROJECT_PRODUCTION_URL: HOST, ...extra }) as NodeJS.ProcessEnv;

describe('settings of the real console on Vercel', () => {
  it('is production on its own tables, with nothing simulated', () => {
    // Settings left over from the demo or a laptop change nothing.
    const c = hostedConfig(env({ APP_ENV: 'demo', DDB_TABLE_PREFIX: 'kgp-console-demo-', DEMO_PASSWORD: 'x' }));
    expect(c).toMatchObject({ production: true, demo: false, simulatorEnabled: false, strictRequests: true, approvals: true, tablePrefix: 'kgp-console-prod-', webOrigin: `https://${HOST}`, allowedOrigins: [`https://${HOST}`], cookie: { secure: true } });
  });
  it('refuses unsafe settings', () => {
    expect(() => hostedConfig(env({ SIMULATOR_ENABLED: 'true' }))).toThrow(/not allowed/);
    expect(() => hostedConfig(env({ APPROVALS: 'off' }))).toThrow(/development only/);
    expect(() => hostedConfig({ VERCEL_PROJECT_PRODUCTION_URL: HOST })).toThrow(/DATABASE_URL/);
    expect(() => hostedConfig({ DATABASE_URL: 'postgresql://x/y' })).toThrow(/WEB_ORIGIN/);
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_TABLE_PREFIX: 'kgp-console-demo-', DATABASE_URL: 'postgresql://x/y' })).toThrow(/never uses DATABASE_URL/);
  });
  it('puts any password safely in the address, and refuses addresses Vercel cannot use', () => {
    const pooler = 'postgresql://postgres.ref:[YOUR-PASSWORD]@aws-1-ap-south-1.pooler.supabase.com:6543/postgres';
    const r = withPassword(pooler, 'a$&@/:#?% b');
    if (!('url' in r)) throw new Error(r.problem);
    expect(decodeURIComponent(new URL(r.url).password)).toBe('a$&@/:#?% b');
    expect(r.shown).toBe('aws-1-ap-south-1.pooler.supabase.com:6543/postgres');
    expect(withPassword(pooler)).toHaveProperty('problem');
    expect(withPassword(pooler.replace('6543', '5432'), 'x')).toHaveProperty('problem');
    expect(withPassword('postgresql://postgres:x@db.ref.supabase.co:5432/postgres')).toHaveProperty('problem');
    expect(withPassword('hello')).toHaveProperty('problem');
  });
});

describe.skipIf(!url)('the real console on one shared PostgreSQL', () => {
  let copies: HostedApp[] = [];
  let sql: Sql;
  let oneTime = '';
  let clock = new Date();
  const pw = 'a-long-new-password-1';
  let auth: Record<string, string> = {};
  const [a, b] = [() => copies[0]!, () => copies[1]!];
  const send = async (c: HostedApp, method: 'POST' | 'PUT', path: string, body: unknown, headers = auth) => {
    const r = await c.app.inject({ method, url: path, ...(await guarded(c.app, method, path, body, { host: HOST, origin: `https://${HOST}`, 'x-forwarded-for': '203.0.113.7', ...headers })) });
    await c.settle();
    return r;
  };
  const get = (c: HostedApp, path: string, headers = auth) => c.app.inject({ method: 'GET', url: path, headers: { host: HOST, ...headers } });
  const signIn = async (c: HostedApp, password: string) => {
    const r = await send(c, 'POST', '/api/auth/login', { email: 'first.admin@example.test', password }, {});
    if (r.statusCode !== 200) return r;
    const cookie = r.cookies.map((x) => `${x.name}=${x.value}`).join('; ');
    auth = { cookie, 'x-csrf-token': (await get(c, '/api/auth/me', { cookie })).json().csrfToken };
    return r;
  };

  beforeAll(async () => {
    sql = connectPostgres(url!, { max: 1 });
    copies = await Promise.all([1, 2, 3].map(() => buildHostedApp(env({ DATABASE_POOL: '2' }), { logger: false, clock: () => clock })));
    await ensureTables(a().stores.db);
    oneTime = await createAdmin(a().stores, 'first.admin@example.test', 'First Admin');
  }, 60_000);
  afterAll(async () => { for (const c of copies) { await c.settle(); await c.app.close(); await c.stores.db.sql?.end(); } await sql?.end(); });

  it('starts empty, and the first Admin must choose a password', async () => {
    expect((await signIn(a(), oneTime)).statusCode).toBe(200);
    expect((await get(b(), '/api/fleet')).statusCode).toBe(403);
    expect((await send(b(), 'POST', '/api/auth/change-password', { currentPassword: oneTime, newPassword: pw })).statusCode).toBeLessThan(300);
    expect((await signIn(b(), pw)).statusCode).toBe(200);
    const me = (await get(a(), '/api/auth/me')).json();
    expect(me).toMatchObject({ simulated: false });
    const fleet = (await get(copies[2]!, '/api/fleet')).json();
    expect(fleet.devices).toEqual([]);
  });

  it('records the address of the person, not of the host in between', async () => {
    const r = await sql.query(`SELECT DISTINCT data->>'ip' AS ip FROM "kgp-console-prod-audit" WHERE data->>'action' = 'Login'`);
    expect(r.rows).toEqual([{ ip: '203.0.113.7' }]);
  });

  it('refuses other websites, requests sent twice, and unsealed passwords', async () => {
    const g = await guarded(a().app, 'POST', '/api/ws-ticket', {}, { host: HOST, ...auth });
    const twice = async (c: HostedApp, origin: string) => c.app.inject({ method: 'POST', url: '/api/ws-ticket', payload: {}, headers: { ...g.headers, origin } });
    expect((await twice(a(), 'https://evil.example')).json().code).toBe('BAD_ORIGIN');
    expect((await twice(a(), `https://${HOST}`)).json()).toMatchObject({ poll: true });
    expect((await twice(b(), `https://${HOST}`)).json().code).toBe('REPLAY');
    expect((await a().app.inject({ method: 'POST', url: '/api/auth/login', headers: { host: HOST }, payload: { email: 'first.admin@example.test', password: pw } })).statusCode).toBe(400);
  });

  it('says that no broker is connected, and never claims that a command was sent', async () => {
    expect((await get(a(), '/api/settings')).json().broker.connection).toBe('disconnected');
    const { stores } = a();
    const at = clock.toISOString();
    await stores.sites.put({ id: 'site_x', name: 'Bhimavaram', order: 1, createdAt: at });
    await stores.devices.create({ id: 'dev_x', slug: 'pump-1', name: 'PUMP-1', typeKey: 'motor', siteId: 'site_x', network: 'LTE', expectedIntervalSec: 15, commandMode: 'json', capabilities: { reboot: true, ota: true }, simulated: false, createdAt: at });
    const info = (await get(b(), '/api/devices/dev_x/control')).json();
    expect(info.blocked).toMatch(/broker is not connected/);
    expect(info.actions.every((x: { allowed: boolean }) => !x.allowed)).toBe(true);
    const r = await send(b(), 'POST', '/api/devices/dev_x/commands', { action: 'on', password: pw, reason: 'test of refusal', acceptWarning: true });
    expect(r.statusCode).toBe(409);
    expect(await stores.commands.forDevice('dev_x', 5)).toEqual([]);
  });

  it('shares live updates between copies, once a page has a starting point', async () => {
    const start = (await send(a(), 'POST', '/api/live/poll', {})).json();
    clock = new Date(clock.getTime() + 5000);
    const { SharedLiveLog } = await import('../src/live/shared-log.ts');
    const live = new SharedLiveLog(b().stores.db, () => clock);
    live.reading({ siteId: 'site_x', deviceId: 'dev_x', at: clock.toISOString(), receivedAt: clock.toISOString(), values: { current: 4 } });
    await live.settle();
    const r = (await send(copies[2]!, 'POST', '/api/live/poll', { cursor: start.cursor })).json();
    expect(r.events).toMatchObject([{ type: 'readings', items: [{ deviceId: 'dev_x', values: { current: 4 } }] }]);
  });

  it('runs a timed job on one copy only', async () => {
    const { Leases } = await import('../src/store/leases.ts');
    const got = await Promise.all(copies.map((c) => new Leases(c.stores.db, () => clock).lease('test', 10_000)));
    expect(got.filter(Boolean)).toHaveLength(1);
    await sql.query(`INSERT INTO "kgp-console-prod-ephemeral" (pk, sk, ttl, data) VALUES ('OLD', 'x', 1, '{}')`);
    await Promise.all(copies.map((c) => c.jobs()));
    expect((await sql.query(`SELECT 1 FROM "kgp-console-prod-ephemeral" WHERE pk = 'OLD'`)).rows).toHaveLength(0);
  });
});
