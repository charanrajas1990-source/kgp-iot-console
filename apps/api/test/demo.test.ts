/**
 * The hosted demo (APP_ENV=demo): simulated data only, nothing real reachable, same rules as
 * everywhere. Vercel runs several copies of the function at once, so these tests run two copies of
 * the demo on one database and switch between them, as Vercel does.
 */
import { SAMPLE_DEVICES, SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { firmwareFile } from './firmware-file.ts';
import { guarded } from './sealed.ts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { DEMO_ACCOUNTS, buildDemoApp, demoConfig, startDemo, type DemoApp, type LocalDemo } from '../src/demo/runtime.ts';
import { demoSessionKey } from '../src/demo/sessions.ts';
import { createStores } from '../src/store/index.ts';

const PASSWORD = 'demo-password-for-tests';
const HOST = 'kgp-demo.example.test';
let a: LocalDemo;
let b: DemoApp;

beforeAll(async () => {
  a = await startDemo({ password: PASSWORD, intervalSec: 3, logger: false });
  const config = demoConfig({}, { DDB_ENDPOINT: a.endpoint, DEFAULT_INTERVAL_SEC: '3' });
  b = await buildDemoApp({ config, stores: createStores(config), logger: false, sessionKey: demoSessionKey(PASSWORD) });
}, 120_000);
afterAll(async () => { await b?.settle(); await b?.app.close(); await a?.stop(); });

type Copy = DemoApp;
async function signIn(email: string, at: Copy = a) {
  const r = await at.app.inject({ method: 'POST', url: '/api/auth/login', ...(await guarded(at.app, 'POST', '/api/auth/login', { email, password: PASSWORD }, { host: HOST, origin: `https://${HOST}` })) });
  expect(r.statusCode, r.body).toBe(200);
  const cookie = r.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const me = await at.app.inject({ method: 'GET', url: '/api/auth/me', headers: { host: HOST, cookie } });
  const csrf = me.json().csrfToken as string;
  const req = async (copy: Copy, method: 'GET' | 'POST', url: string, payload?: unknown, origin = `https://${HOST}`) => {
    const res = await copy.app.inject({ method, url, ...(await guarded(copy.app, method, url, payload, { host: HOST, cookie, 'x-csrf-token': csrf, origin })) });
    await copy.settle();
    return res;
  };
  return { me: me.json(), req };
}
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
type Ev = { type: string; items?: { deviceId: string; at: string; values: Record<string, unknown> }[]; command?: { id: string; status: string } };

describe('demo configuration', () => {
  it('uses only its own tables, its in-process database or AWS, and no email or AWS console settings', () => {
    expect(() => loadConfig({ APP_ENV: 'demo' })).toThrow(/kgp-console-demo-/);
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_TABLE_PREFIX: 'kgp-console-prod-' })).toThrow(/kgp-console-demo-/);
    expect(() => demoConfig({}, { DDB_ENDPOINT: 'http://dynamodb.example.test:8000' })).toThrow(/in-process database/);
    expect(() => demoConfig({}, { EMAIL_TRANSPORT: 'ses' })).toThrow(/no email/);
    expect(() => demoConfig({}, { ORIGIN_VERIFY: 'x'.repeat(32) })).toThrow(/AWS settings/);
    const aws = demoConfig({});
    expect(aws).toMatchObject({ ddbEndpoint: undefined, tablePrefix: 'kgp-console-demo-', production: false, simulatorEnabled: true, startLocalBridge: false, cookie: { secure: true }, email: { transport: 'off' } });
  });

  it('still never allows simulated devices in production', () => {
    expect(() => loadConfig({ APP_ENV: 'production', SIMULATOR_ENABLED: 'true', ORIGIN_VERIFY: 'v'.repeat(32) })).toThrow(/not allowed/);
  });

  it('refuses a weak demo password', async () => {
    await expect(startDemo({ password: 'short' })).rejects.toThrow(/DEMO_PASSWORD/);
  });
});

describe('demo console on two copies sharing one database', () => {
  it('a sign-in on one copy works on the other, labelled as a simulated demo', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email, a);
    expect(admin.me).toMatchObject({ role: 'Admin', environment: 'demo', simulated: true, mustChangePassword: false });
    const onB = await admin.req(b, 'GET', '/api/auth/me');
    expect(onB.statusCode).toBe(200);
    expect((await admin.req(b, 'POST', '/api/ws-ticket')).json()).toEqual({ ticket: '', poll: true });
  });

  it('each reading is sent once, whichever copies are running, with the same values', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    await sleep(3500);
    await Promise.all([admin.req(a, 'GET', '/api/health'), admin.req(b, 'GET', '/api/health')]);
    const log = (await admin.req(a, 'GET', '/api/manage/messages?minutes=5&limit=500')).json();
    expect(log.health.accepted).toBeGreaterThan(30);
    expect(log.health.duplicates).toBe(0);
    const perSlot = new Map<string, number>();
    for (const m of log.messages as { topic: string; body: string }[]) {
      const ts = (JSON.parse(m.body) as { ts?: number }).ts;
      perSlot.set(`${m.topic}|${ts}`, (perSlot.get(`${m.topic}|${ts}`) ?? 0) + 1);
    }
    expect(Math.max(...perSlot.values())).toBe(1);
  });

  it('live updates reach the person through either copy, only for their sites', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    const op = await signIn(DEMO_ACCOUNTS[1]!.email, b);
    const a0 = (await admin.req(a, 'POST', '/api/live/poll', {})).json();
    const o0 = (await op.req(b, 'POST', '/api/live/poll', {})).json();
    expect(a0.cursor).toBeTruthy();
    await sleep(3500);
    const a1 = (await admin.req(b, 'POST', '/api/live/poll', { cursor: a0.cursor })).json();
    const o1 = (await op.req(a, 'POST', '/api/live/poll', { cursor: o0.cursor })).json();
    const ids = (r: { events: Ev[] }) => r.events.filter((e) => e.type === 'readings').flatMap((e) => e.items!.map((i) => i.deviceId));
    const siteOf = new Map(SAMPLE_DEVICES.map((d) => [d.id, d.siteId]));
    const opSites = new Set(DEMO_ACCOUNTS[1]!.siteIds as string[]);
    expect(new Set(ids(a1).map((d) => siteOf.get(d))).size).toBeGreaterThan(2);
    expect(ids(o1).length).toBeGreaterThan(0);
    expect(ids(o1).every((d) => opSites.has(siteOf.get(d)!))).toBe(true);
    expect(opSites.size).toBeLessThan(SAMPLE_SITES.length);
    expect((await admin.req(a, 'POST', '/api/live/poll', { cursor: 'not a cursor' })).json().events).toEqual([]);
  });

  it('a command sent through one copy is confirmed by the device and seen through the other', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    const dev = SAMPLE_DEVICES.find((d) => d.slug === 'gunupudi-street-light')!;
    const p0 = (await admin.req(b, 'POST', '/api/live/poll', {})).json();
    const sent = await admin.req(a, 'POST', `/api/devices/${dev.id}/commands`, { action: 'on', password: PASSWORD, reason: 'Demo check', acceptWarning: true });
    expect(sent.statusCode, sent.body).toBe(201);
    const id = sent.json().command.id as string;
    await sleep(2300);
    const p1 = (await admin.req(b, 'POST', '/api/live/poll', { cursor: p0.cursor })).json();
    const states = (p1.events as Ev[]).filter((e) => e.type === 'command' && e.command!.id === id).map((e) => e.command!.status);
    expect(states).toContain('confirmed');
    expect((await admin.req(b, 'GET', '/api/manage/audit')).body).toMatch(/Demo check/);
  });

  it('an update asked for by one Admin, approved by the other, reaches the simulated device', async () => {
    const [one, two] = [await signIn('admin@demo.kgp.invalid'), await signIn('approver@demo.kgp.invalid', b)];
    const up = await one.req(a, 'POST', '/api/firmware', { typeKey: 'motor', version: '3.0.0', notes: 'Test', fileName: 'm.ino.bin', data: firmwareFile('3.0.0').toString('base64') });
    expect(up.statusCode, up.body).toBe(201);
    const dev = (await one.req(a, 'GET', '/api/firmware/motor-3.0.0/devices')).json().devices.find((d: { online: boolean }) => d.online);
    const ask = await one.req(a, 'POST', '/api/updates', { firmwareId: 'motor-3.0.0', target: { deviceIds: [dev.id] }, waitMin: 5, confirm: { password: PASSWORD, reason: 'Demo of an update' } });
    expect(ask.statusCode, ask.body).toBe(202);
    const yes = await two.req(b, 'POST', `/api/approvals/${ask.json().approval.id}/approve`, { password: PASSWORD });
    expect(yes.json().approval, yes.body).toMatchObject({ outcome: 'done' });
    let last = '';
    for (let i = 0; i < 40 && last !== 'updated' && last !== 'failed'; i++) {
      await sleep(1000);
      last = (await one.req(i % 2 ? a : b, 'GET', `/api/updates/${yes.json().approval.outcomeId}`)).json().update.devices[0].stage;
    }
    expect(last).toBe('updated');
  }, 60_000);

  it('accepts changes only from its own address', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    expect((await admin.req(a, 'POST', '/api/live/poll', {}, 'https://evil.example')).statusCode).toBe(403);
    expect((await admin.req(b, 'POST', '/api/live/poll', {}, `http://${HOST}`)).statusCode).toBe(403);
  });

  it('a Viewer cannot send commands, here as everywhere', async () => {
    const viewer = await signIn(DEMO_ACCOUNTS[2]!.email);
    const dev = SAMPLE_DEVICES.find((d) => d.slug === 'gunupudi-street-light')!;
    expect((await viewer.req(b, 'POST', `/api/devices/${dev.id}/commands`, { action: 'off', password: PASSWORD, reason: 'x' })).statusCode).toBe(403);
  });
});

describe('demo copies that share nothing (Vercel without a shared database)', () => {
  let x: LocalDemo;
  let y: LocalDemo;
  let z: LocalDemo;
  beforeAll(async () => {
    [x, y, z] = await Promise.all([
      startDemo({ password: PASSWORD, logger: false, historyInBackground: true, hourlyHistoryDays: 1 }),
      startDemo({ password: PASSWORD, logger: false, historyInBackground: true, hourlyHistoryDays: 1 }),
      startDemo({ password: 'another-demo-password', logger: false, historyInBackground: true, hourlyHistoryDays: 1 }),
    ]);
  }, 120_000);
  afterAll(async () => { await Promise.all([x?.stop(), y?.stop(), z?.stop()]); });

  const get = (d: LocalDemo, cookie: string) => d.app.inject({ method: 'GET', url: '/api/auth/me', headers: { host: HOST, cookie } });

  it('a sign-in on one copy is accepted by another, and changes made there pass the CSRF check', async () => {
    const { req, me } = await signIn(DEMO_ACCOUNTS[1]!.email, x);
    expect(me.role).toBe('Operator');
    const onY = await req(y, 'GET', '/api/auth/me');
    expect(onY.statusCode).toBe(200);
    expect(onY.json()).toMatchObject({ role: 'Operator', siteIds: DEMO_ACCOUNTS[1]!.siteIds });
    // Site rules still come from the server: the Operator's two sites only, on either copy.
    const sites = (await req(y, 'GET', '/api/sites')).json().sites as { id: string }[];
    expect(sites.map((s) => s.id).sort()).toEqual([...(DEMO_ACCOUNTS[1]!.siteIds as string[])].sort());
    expect((await req(y, 'POST', '/api/live/poll', {})).statusCode).toBe(200);
  });

  it('refuses a changed, forged or other-password cookie', async () => {
    const r = await x.app.inject({ method: 'POST', url: '/api/auth/login', ...(await guarded(x.app, 'POST', '/api/auth/login', { email: DEMO_ACCOUNTS[2]!.email, password: PASSWORD }, { host: HOST, origin: `https://${HOST}` })) });
    const c = r.cookies[0]!;
    const [v, body, sig] = c.value.split('.');
    const payload = JSON.parse(Buffer.from(body!, 'base64url').toString()) as Record<string, string>;
    const promoted = Buffer.from(JSON.stringify({ ...payload, u: 'usr_demo_admin' })).toString('base64url');
    expect((await get(y, `${c.name}=${c.value}`)).statusCode).toBe(200);
    expect((await get(y, `${c.name}=${v}.${promoted}.${sig}`)).statusCode).toBe(401);
    expect((await get(y, `${c.name}=${v}.${body}.${'A'.repeat(sig!.length)}`)).statusCode).toBe(401);
    expect((await get(z, `${c.name}=${c.value}`)).statusCode).toBe(401);
  });

  it('signing out ends the session on that copy', async () => {
    const { req } = await signIn(DEMO_ACCOUNTS[0]!.email, x);
    expect((await req(x, 'POST', '/api/auth/logout')).statusCode).toBeLessThan(300);
    expect((await req(x, 'GET', '/api/auth/me')).statusCode).toBe(401);
  });
});
