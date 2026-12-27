import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '@kgp/shared';
import { loadConfig } from '../src/config.ts';
import { Client, createUser, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
});
afterAll(async () => h?.stop());

const linkFor = async (email: string) => {
  const mail = (await h.stores.ephemeral.outbox()).find((m) => m.to.includes(email) && m.subject.startsWith('Reset'));
  return mail?.text.match(/reset-password#([\w-]+)/)?.[1];
};

describe('forgotten password by email', () => {
  it('the sign-in page can ask whether reset by email is offered', async () => {
    const r = await new Client(h.apiUrl).req('GET', '/api/auth/options');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ passwordResetByEmail: true, org: { name: 'KGP Inovation', timeZone: 'Asia/Kolkata' } });
  });

  it('answers the same for unknown emails and sends nothing', async () => {
    const before = (await h.stores.ephemeral.outbox()).length;
    const r = await new Client(h.apiUrl).req('POST', '/api/auth/forgot', { email: 'nobody@example.test' });
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: true });
    expect((await h.stores.ephemeral.outbox()).length).toBe(before);
  });

  it('emails a single-use link; a weak password does not use it up; old sessions end', async () => {
    const u = await createUser(h.stores, 'Operator', '*');
    const old = new Client(h.apiUrl);
    expect((await old.login(u.email, u.password)).status).toBe(200);
    const anon = new Client(h.apiUrl);
    await anon.req('POST', '/api/auth/forgot', { email: u.email.toUpperCase() });
    const token = await linkFor(u.email);
    expect(token).toBeTruthy();
    const mail = (await h.stores.ephemeral.outbox()).find((m) => m.to.includes(u.email))!;
    expect(mail.text).toContain('http://localhost:5173/reset-password#');
    expect(mail.text).toContain('within 30 minutes');

    let r = await anon.req('POST', '/api/auth/reset', { token, newPassword: 'short' });
    expect(r.status).toBe(400);
    r = await anon.req('POST', '/api/auth/reset', { token, newPassword: 'a much better password 42' });
    expect(r.status).toBe(200);
    expect((await old.req('GET', '/api/auth/me')).status).toBe(401);
    expect((await new Client(h.apiUrl).login(u.email, 'a much better password 42')).status).toBe(200);
    r = await anon.req('POST', '/api/auth/reset', { token, newPassword: 'another good password 43' });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/expired or was already used/);
  });

  it('a link stops working after 30 minutes', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    h.clock.now = new Date();
    await new Client(h.apiUrl).req('POST', '/api/auth/forgot', { email: u.email });
    const token = await linkFor(u.email);
    h.clock.now = new Date(Date.now() + 31 * 60_000);
    const r = await new Client(h.apiUrl).req('POST', '/api/auth/reset', { token, newPassword: 'a much better password 42' });
    expect(r.status).toBe(400);
    h.clock.now = new Date();
  });

  it('limits how often one email can ask', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    for (let i = 0; i < 6; i++) await new Client(h.apiUrl).req('POST', '/api/auth/forgot', { email: u.email });
    const sent = (await h.stores.ephemeral.outbox()).filter((m) => m.to.includes(u.email));
    expect(sent.length).toBe(3);
  });

  it('the local production preview may call the API; production allows only what is configured', async () => {
    expect(loadConfig({}).allowedOrigins).toEqual(['http://localhost:5173', 'http://localhost:4173']);
    expect(loadConfig({ APP_ENV: 'production', ORIGIN_VERIFY: 'v'.repeat(32), WEB_ORIGIN: 'https://console.example.invalid' }).allowedOrigins).toEqual(['https://console.example.invalid']);
    const ok = await fetch(`${h.apiUrl}/api/auth/forgot`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:4173' }, body: JSON.stringify({ email: 'x@example.test' }) });
    expect(ok.status).toBe(200);
    const bad = await fetch(`${h.apiUrl}/api/auth/forgot`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' }, body: JSON.stringify({ email: 'x@example.test' }) });
    expect(bad.status).toBe(403);
  });

  it('the development outbox can never be used in production', () => {
    expect(() => loadConfig({ APP_ENV: 'production', EMAIL_TRANSPORT: 'outbox' })).toThrow(/development only/);
    expect(loadConfig({ APP_ENV: 'production', ORIGIN_VERIFY: 'v'.repeat(32) }).email.transport).toBe('off');
  });
});

describe('every Phase 3 route as every role', () => {
  const routes = (): { method: string; path: string; body?: unknown; allow: Role[] }[] => [
    { method: 'GET', path: '/api/devices/dev_motor/control', allow: ['Admin', 'Vendor', 'Operator', 'Viewer'] },
    { method: 'POST', path: '/api/devices/dev_motor/commands', body: { action: 'on', password: 'x', reason: 'Testing' }, allow: ['Admin', 'Vendor', 'Operator'] },
    { method: 'GET', path: '/api/commands/reboot-candidates', allow: ['Admin', 'Vendor'] },
    { method: 'POST', path: '/api/commands/reboot', body: { confirmCount: 1, password: 'x', reason: 'Testing' }, allow: ['Admin', 'Vendor'] },
    { method: 'GET', path: '/api/alerts', allow: ['Admin', 'Vendor', 'Operator', 'Viewer'] },
    { method: 'POST', path: '/api/alerts/al_none/ack', body: { note: 'Checked' }, allow: ['Admin', 'Vendor', 'Operator'] },
    { method: 'GET', path: '/api/alert-rules', allow: ['Admin'] },
    { method: 'PUT', path: '/api/alert-rules/types/tank', body: { enabled: false, delaySec: 0, cooldownMin: 0, email: true, offline: { enabled: true, email: true } }, allow: ['Admin'] },
    { method: 'DELETE', path: '/api/alert-rules/types/tank', allow: ['Admin'] },
    { method: 'PUT', path: '/api/alert-rules/devices/dev_tank', body: { enabled: false, delaySec: 0, cooldownMin: 0, email: true, offline: { enabled: true, email: true } }, allow: ['Admin'] },
    { method: 'DELETE', path: '/api/alert-rules/devices/dev_tank', allow: ['Admin'] },
    { method: 'GET', path: '/api/settings', allow: ['Admin'] },
    { method: 'PUT', path: '/api/settings', body: { alertEmails: true }, allow: ['Admin'] },
    { method: 'POST', path: '/api/settings/test-email', allow: ['Admin'] },
    { method: 'GET', path: '/api/dev/outbox', allow: ['Admin'] },
  ];

  for (const role of ['Admin', 'Vendor', 'Operator', 'Viewer'] as Role[]) {
    it(`${role} with all sites`, async () => {
      const { client } = await signedIn(h, role, '*');
      for (const r of routes()) {
        const res = await client.req(r.method, r.path, r.body);
        const msg = `${role} ${r.method} ${r.path} → ${res.status} ${JSON.stringify(res.json).slice(0, 100)}`;
        if (r.allow.includes(role)) expect(res.status, msg).not.toBe(403);
        else expect(res.status, msg).toBe(403);
        expect(res.status, msg).toBeLessThan(500);
      }
    });
  }

  it('signed out: 401 everywhere', async () => {
    const anon = new Client(h.apiUrl);
    for (const r of routes()) expect((await anon.req(r.method, r.path, r.body)).status, `${r.method} ${r.path}`).toBe(401);
  });

  it('without the CSRF token: 403 on every change', async () => {
    const { client } = await signedIn(h, 'Admin', '*');
    client.csrf = '';
    for (const r of routes().filter((x) => x.method !== 'GET')) {
      const res = await client.req(r.method, r.path, r.body);
      expect(res.status, `${r.method} ${r.path}`).toBe(403);
      expect(res.json.code).toBe('CSRF');
    }
  });

  it('from the wrong site: the device does not exist for you', async () => {
    const { client, user } = await signedIn(h, 'Operator', ['site_b']);
    expect((await client.req('GET', '/api/devices/dev_motor/control')).status).toBe(404);
    expect((await client.req('POST', '/api/devices/dev_motor/commands', { action: 'on', password: user.password, reason: 'Testing', acceptWarning: true })).status).toBe(404);
    const alerts = await client.req('GET', '/api/alerts?status=all&site=site_a');
    expect(alerts.json.alerts).toEqual([]);
  });
});
