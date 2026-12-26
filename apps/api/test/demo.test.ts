/** The hosted demo (APP_ENV=demo): simulated data only, nothing real reachable, same rules as everywhere. */
import { SAMPLE_DEVICES, SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { DEMO_ACCOUNTS, startDemo, type DemoRuntime } from '../src/demo/runtime.ts';

const PASSWORD = 'demo-password-for-tests';
const HOST = 'kgp-demo.example.test';
let demo: DemoRuntime;
let startMs = 0;

beforeAll(async () => {
  const t = Date.now();
  demo = await startDemo({ password: PASSWORD, intervalSec: 3, logger: false });
  startMs = Date.now() - t;
}, 120_000);
afterAll(async () => { await demo?.stop(); });

async function signIn(email: string) {
  const r = await demo.app.inject({ method: 'POST', url: '/api/auth/login', headers: { host: HOST, origin: `https://${HOST}` }, payload: { email, password: PASSWORD } });
  expect(r.statusCode, r.body).toBe(200);
  const cookie = r.cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  const me = await demo.app.inject({ method: 'GET', url: '/api/auth/me', headers: { host: HOST, cookie } });
  const csrf = me.json().csrfToken as string;
  const req = (method: 'GET' | 'POST', url: string, payload?: unknown, origin = `https://${HOST}`) =>
    demo.app.inject({ method, url, headers: { host: HOST, cookie, 'x-csrf-token': csrf, origin }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { me: me.json(), req };
}
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

describe('demo configuration', () => {
  it('only runs on its own in-process database, without email or AWS settings', () => {
    expect(() => loadConfig({ APP_ENV: 'demo' })).toThrow(/in-process database/);
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_ENDPOINT: 'https://dynamodb.ap-south-1.amazonaws.com' })).toThrow(/in-process database/);
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_ENDPOINT: 'http://127.0.0.1:9000', EMAIL_TRANSPORT: 'ses' })).toThrow(/no email/);
    expect(() => loadConfig({ APP_ENV: 'demo', DDB_ENDPOINT: 'http://127.0.0.1:9000', ORIGIN_VERIFY: 'x'.repeat(32) })).toThrow(/AWS/);
    const c = loadConfig({ APP_ENV: 'demo', DDB_ENDPOINT: 'http://127.0.0.1:9000' });
    expect(c).toMatchObject({ production: false, simulatorEnabled: true, startLocalBridge: false, cookie: { secure: true }, email: { transport: 'off' } });
  });

  it('still never allows simulated devices in production', () => {
    expect(() => loadConfig({ APP_ENV: 'production', SIMULATOR_ENABLED: 'true', ORIGIN_VERIFY: 'v'.repeat(32) })).toThrow(/not allowed/);
  });

  it('refuses a weak demo password', async () => {
    await expect(startDemo({ password: 'short' })).rejects.toThrow(/DEMO_PASSWORD/);
  });

  it('starts in a reasonable time for a serverless cold start', () => {
    expect(startMs).toBeLessThan(60_000);
    console.log(`demo cold start: ${startMs} ms`);
  });
});

describe('demo console', () => {
  it('signs in and is labelled as a simulated demo', async () => {
    const { me } = await signIn(DEMO_ACCOUNTS[0]!.email);
    expect(me).toMatchObject({ role: 'Admin', environment: 'demo', simulated: true, mustChangePassword: false });
  });

  it('sends live updates by polling, filtered to the person\'s sites', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    const op = await signIn(DEMO_ACCOUNTS[1]!.email);
    expect((await admin.req('POST', '/api/ws-ticket')).json()).toEqual({ ticket: '', poll: true });
    const a0 = (await admin.req('POST', '/api/live/poll', {})).json();
    const o0 = (await op.req('POST', '/api/live/poll', {})).json();
    expect(a0.id).toBeTruthy();
    await sleep(3500);
    const a1 = (await admin.req('POST', '/api/live/poll', { id: a0.id })).json();
    const o1 = (await op.req('POST', '/api/live/poll', { id: o0.id })).json();
    expect(a1.id).toBe(a0.id);
    const ids = (r: { events: { type: string; items?: { deviceId: string }[] }[] }) => r.events.filter((e) => e.type === 'readings').flatMap((e) => e.items!.map((i) => i.deviceId));
    const siteOf = new Map(SAMPLE_DEVICES.map((d) => [d.id, d.siteId]));
    const opSites = new Set(DEMO_ACCOUNTS[1]!.siteIds as string[]);
    expect(new Set(ids(a1).map((d) => siteOf.get(d))).size).toBeGreaterThan(2);
    expect(ids(o1).length).toBeGreaterThan(0);
    expect(ids(o1).every((d) => opSites.has(siteOf.get(d)!))).toBe(true);
    expect(opSites.size).toBeLessThan(SAMPLE_SITES.length);
  });

  it('a command to a simulated device is confirmed by that device, and audited', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    const dev = SAMPLE_DEVICES.find((d) => d.slug === 'gunupudi-street-light')!;
    const p0 = (await admin.req('POST', '/api/live/poll', {})).json();
    const sent = await admin.req('POST', `/api/devices/${dev.id}/commands`, { action: 'on', password: PASSWORD, reason: 'Demo check', acceptWarning: true });
    expect(sent.statusCode, sent.body).toBe(201);
    const id = sent.json().command.id as string;
    await sleep(1600);
    const p1 = (await admin.req('POST', '/api/live/poll', { id: p0.id })).json();
    const states = p1.events.filter((e: { type: string; command?: { id: string } }) => e.type === 'command' && e.command!.id === id).map((e: { command: { status: string } }) => e.command.status);
    expect(states).toContain('confirmed');
    const audit = await admin.req('GET', '/api/manage/audit');
    expect(audit.body).toMatch(/Demo check/);
  });

  it('accepts changes only from its own address', async () => {
    const admin = await signIn(DEMO_ACCOUNTS[0]!.email);
    expect((await admin.req('POST', '/api/live/poll', {}, 'https://evil.example')).statusCode).toBe(403);
    expect((await admin.req('POST', '/api/live/poll', {}, `http://${HOST}`)).statusCode).toBe(403);
  });

  it('a Viewer cannot send commands, here as everywhere', async () => {
    const viewer = await signIn(DEMO_ACCOUNTS[2]!.email);
    const dev = SAMPLE_DEVICES.find((d) => d.slug === 'gunupudi-street-light')!;
    expect((await viewer.req('POST', `/api/devices/${dev.id}/commands`, { action: 'off', password: PASSWORD, reason: 'x' })).statusCode).toBe(403);
  });
});
