/** Scope 9 to 11: sealed passwords, one-time requests, settings, data keeping, failed-command alerts, phone notifications. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newNonce, NONCE_HEADER, sealContext, sealText, TIME_HEADER, type SealKey, type SettingsDto } from '@kgp/shared';
import { commandOutcome, evaluateReading } from '../src/domain/alerts.ts';
import { runRetention } from '../src/domain/retention.ts';
import { PasswordSeal } from '../src/http/seal.ts';
import { allowedPushEndpoint, WebPush } from '../src/notify/push.ts';
import type { Command } from '../src/store/commands.ts';
import { Client, createUser, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
let admin: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => { h = await startHarness({ bridge: false }); await seedBasic(h.stores); admin = await signedIn(h, 'Admin', '*'); });
afterAll(async () => h?.stop());

const guard = (time = h.clock.now.toISOString(), nonce = newNonce()) => ({ [NONCE_HEADER]: nonce, [TIME_HEADER]: time });
const key = async () => (await new Client(h.apiUrl).req('GET', '/api/auth/key')).json as SealKey;

describe('passwords inside requests (SEC-02, SEC-03)', () => {
  it('signs in with a sealed password, which opens only in the request it was made for', async () => {
    const u = await createUser(h.stores, 'Operator', ['site_a']);
    const k = await key();
    const g = guard();
    const password = await sealText(k, sealContext('POST', '/api/auth/login', g[NONCE_HEADER]!, g[TIME_HEADER]!), u.password);
    expect(password).not.toContain(u.password);
    const send = (headers: Record<string, string>) => new Client(h.apiUrl).req('POST', '/api/auth/login', { email: u.email, password }, headers);
    expect((await send(g)).status).toBe(200);
    const copied = await send(g);
    expect([copied.status, copied.json.code]).toEqual([400, 'REPLAY']);
    const moved = await send(guard());
    expect([moved.status, moved.json.code]).toEqual([400, 'SEAL_BROKEN']);
  });
  it('refuses an old request, a used number and a key from another server', async () => {
    const old = await admin.client.req('PUT', '/api/settings', { alertEmails: true }, guard(new Date(h.clock.now.getTime() - 6 * 60_000).toISOString()));
    expect([old.status, old.json.code]).toEqual([400, 'REPLAY']);
    const g = guard();
    expect((await admin.client.req('PUT', '/api/settings', { alertEmails: true }, g)).status).toBe(200);
    expect((await admin.client.req('PUT', '/api/settings', { alertEmails: true }, g)).status).toBe(400);
    const other = new PasswordSeal(Buffer.alloc(32, 1));
    const g2 = guard();
    const sealed = await sealText(other, sealContext('POST', '/api/auth/login', g2[NONCE_HEADER]!, g2[TIME_HEADER]!), 'whatever');
    const r = await new Client(h.apiUrl).req('POST', '/api/auth/login', { email: 'a@b.co', password: sealed }, g2);
    expect([r.status, r.json.code]).toEqual([400, 'SEAL_KEY_CHANGED']);
  });
  it('makes the same key from the same secret, so every server copy can open it', () => {
    expect(new PasswordSeal(Buffer.alloc(32, 7)).publicKey).toBe(new PasswordSeal(Buffer.alloc(32, 7)).publicKey);
    expect(new PasswordSeal(Buffer.alloc(32, 7)).publicKey).not.toBe(new PasswordSeal(Buffer.alloc(32, 8)).publicKey);
  });
});

describe('settings (scope 10)', () => {
  const put = (b: unknown) => admin.client.req('PUT', '/api/settings', b);
  it('saves each part without touching the others, and writes the audit log', async () => {
    const plan = { liveSec: 20, idleSec: 200 };
    await h.stores.settings.put({ ...(await h.stores.settings.get()), typeIntervals: { tank: plan } });
    expect((await put({ organisation: { name: 'KGP Test', timeZone: 'Asia/Dubai' } })).status).toBe(200);
    expect((await put({ broker: { host: 'broker.example.test', port: 8883 } })).status).toBe(200);
    const r = await put({ retention: { readingsDays: 30, summariesMonths: 24, alertsMonths: 12, messagesMonths: 6 } });
    const s = r.json as SettingsDto;
    expect(s).toMatchObject({ organisation: { name: 'KGP Test', timeZone: 'Asia/Dubai' }, broker: { host: 'broker.example.test', port: 8883, placeholder: false, connection: 'connected' }, retention: { readingsDays: 30 } });
    expect((await h.stores.settings.get()).typeIntervals).toEqual({ tank: plan });
    expect((await admin.client.req('GET', '/api/auth/me')).json.org.name).toBe('KGP Test');
    const code = await admin.client.req('GET', '/api/devices/dev_tank/starter-code');
    expect(code.text).toContain('broker.example.test');
    const log = (await h.stores.audit.month(h.clock.now.toISOString().slice(0, 7))).entries.filter((e) => e.action === 'Settings changed').map((e) => e.detail).join('\n');
    expect(log).toContain('KGP Inovation → KGP Test');
    expect(log).toContain('Broker address');
    expect(log).toContain('Detailed readings kept 90 → 30 days');
  });
  it('refuses values that make no sense, and other roles', async () => {
    expect((await put({ retention: { readingsDays: 1, summariesMonths: 24, alertsMonths: 12, messagesMonths: 6 } })).status).toBe(400);
    expect((await put({ organisation: { name: '<b>x</b>', timeZone: 'Asia/Dubai' } })).status).toBe(400);
    expect((await put({ organisation: { name: 'x', timeZone: 'Mars/Base' } })).status).toBe(400);
    expect((await put({ broker: { host: 'mqtt://x', port: 1 } })).status).toBe(400);
    expect((await put({ alertRoles: [] })).status).toBe(400);
    for (const role of ['Vendor', 'Operator', 'Viewer'] as const) {
      const c = (await signedIn(h, role, '*', { vendor: 'X' })).client;
      expect((await c.req('GET', '/api/settings')).status, role).toBe(403);
      expect((await c.req('PUT', '/api/settings', { alertEmails: false })).status, role).toBe(403);
      expect((await c.req('PUT', '/api/settings/logo', { data: null })).status, role).toBe(403);
    }
  });
  it('accepts a real picture as the logo and nothing else', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]).toString('base64');
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString('base64');
    expect((await admin.client.req('PUT', '/api/settings/logo', { data: svg })).status).toBe(400);
    const r = await admin.client.req('PUT', '/api/settings/logo', { data: png });
    expect(r.json.organisation.logo).toMatch(/^\/api\/org\/logo\?v=/);
    const pic = await new Client(h.apiUrl).req('GET', '/api/org/logo');
    expect(pic.headers.get('content-type')).toBe('image/png');
    expect((await admin.client.req('PUT', '/api/settings/logo', { data: null })).json.organisation.logo).toBeUndefined();
    expect((await new Client(h.apiUrl).req('GET', '/api/org/logo')).status).toBe(404);
  });
});

describe('data keeping (SEC-10)', () => {
  it('deletes old readings, keeps their summaries and the audit log, once a day', async () => {
    const now = h.clock.now.getTime();
    const iso = (days: number) => new Date(now - days * 86_400_000).toISOString();
    for (const d of [100, 31, 29, 1]) await h.stores.telemetry.put({ deviceId: 'dev_tank', at: iso(d), receivedAt: iso(d), values: { level: 50 } }, `r${d}`);
    const m = { count: 1, sum: 1, min: 1, max: 1, first: 1, last: 1, firstAt: iso(100), lastAt: iso(100) };
    await h.stores.summaries.put('D', { deviceId: 'dev_tank', bucket: iso(100).slice(0, 10), messageCount: 1, metrics: { level: m }, updatedAt: iso(100) });
    await h.stores.summaries.put('D', { deviceId: 'dev_tank', bucket: iso(1200).slice(0, 10), messageCount: 1, metrics: { level: m }, updatedAt: iso(1200) });
    const cfg = { stores: h.stores, clock: () => h.clock.now, config: { rawRetentionDays: 90 } };
    expect(await runRetention(cfg)).toMatchObject({ readings: 2, summaries: 1 });
    expect((await h.stores.telemetry.range('dev_tank', iso(200), iso(0))).length).toBe(2);
    expect((await h.stores.summaries.range('D', 'dev_tank', '2000-01-01', '2099-01-01')).length).toBe(1);
    expect(await runRetention(cfg)).toBeNull();
    expect((await h.stores.audit.month(h.clock.now.toISOString().slice(0, 7))).entries.some((e) => e.action === 'Old records deleted')).toBe(true);
  });
});

describe('alerts reach the right people (ALT-04, 06, 07)', () => {
  it('a failed command raises one alert; the next that works ends it; the phone is told', async () => {
    const inA = await createUser(h.stores, 'Operator', ['site_a']);
    const inB = await createUser(h.stores, 'Operator', ['site_b']);
    const sent: { endpoint: string; payload: string }[] = [];
    const push = new WebPush(h.stores, Buffer.alloc(32, 3), 'https://console.example.test', undefined, async (s, payload) => {
      if (s.endpoint.endsWith('/gone')) throw Object.assign(new Error('gone'), { statusCode: 410 });
      sent.push({ endpoint: s.endpoint, payload });
    });
    const sub = (userId: string, id: string) => h.stores.push.put({ userId, endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, p256dh: 'x', auth: 'y', createdAt: '' });
    await sub(inA.id, 'a'); await sub(inA.id, 'gone'); await sub(inB.id, 'b');
    const deps = { ...h.alertDeps, push };
    const c = { deviceId: 'dev_motor', actionLabel: 'Turn on', status: 'no_reply' } as Command;
    await commandOutcome(deps, c, false);
    await commandOutcome(deps, c, false);
    const active = async () => (await h.stores.alerts.active()).filter((a) => a.kind === 'command');
    expect(await active()).toHaveLength(1);
    expect(sent.map((s) => s.endpoint)).toEqual(['https://fcm.googleapis.com/fcm/send/a']);
    expect(sent[0]!.payload).toContain('got no answer');
    expect(await h.stores.push.forUser(inA.id)).toHaveLength(1);
    await commandOutcome(deps, { ...c, status: 'confirmed' }, true);
    expect(await active()).toHaveLength(0);
  });
  it('only the chosen roles are told', async () => {
    await admin.client.req('PUT', '/api/settings', { alertRoles: ['Admin'] });
    const op = await createUser(h.stores, 'Operator', '*');
    for (const s of [0, 15]) await evaluateReading(h.alertDeps, (await h.stores.devices.getMeta('dev_tank'))!, { level: 2 }, new Date(h.clock.now.getTime() + s * 1000).toISOString());
    const mail = (await h.stores.ephemeral.outbox()).find((m) => m.subject.includes('OHSS-OVERHEAD-TANK'))!;
    expect(mail.to).toContain(admin.user.email);
    expect(mail.to).not.toContain(op.email);
  });
  it('calls only real push services', async () => {
    expect(allowedPushEndpoint('https://web.push.apple.com/abc')).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.test/?fcm.googleapis.com', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:8443/x']) expect(allowedPushEndpoint(bad), bad).toBe(false);
    const r = await admin.client.req('POST', '/api/auth/push', { endpoint: 'https://169.254.169.254/latest', p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) });
    expect(r.status).toBe(400);
  });
});

describe('starting for real', () => {
  it('Node itself can load the notification module (the test runner is more forgiving about imports)', async () => {
    const { execFileSync } = await import('node:child_process');
    const file = new URL('../src/notify/push.ts', import.meta.url).href;
    const out = execFileSync(process.execPath, ['--import', 'tsx', '-e', `import(${JSON.stringify(file)}).then((m) => console.log(typeof m.WebPush))`], { cwd: new URL('..', import.meta.url).pathname.replace(/%20/g, ' '), encoding: 'utf8' });
    expect(out.trim()).toBe('function');
  });
});
