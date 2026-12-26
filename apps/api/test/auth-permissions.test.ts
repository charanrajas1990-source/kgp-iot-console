import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Role } from '@kgp/shared';
import { Client, createUser, seedBasic, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
  await seedBasic(h.stores);
});
afterAll(async () => h?.stop());

describe('login and sessions', () => {
  it('rejects a wrong password with a plain message and audits it', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const c = new Client(h.apiUrl);
    const r = await c.login(u.email, 'wrong-password');
    expect(r.status).toBe(401);
    expect(r.json.message).toBe('Email or password is not correct.');
    expect(c.cookie).toBe('');
  });

  it('gives an httpOnly, SameSite=Strict session cookie and no password in the response', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const res = await fetch(`${h.apiUrl}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: u.password }) });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|scrypt/);
  });

  it('locks an email after 5 failed attempts', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const c = new Client(h.apiUrl);
    for (let i = 0; i < 5; i++) expect((await c.login(u.email, 'nope')).status).toBe(401);
    const r = await c.login(u.email, u.password);
    expect(r.status).toBe(429);
  });

  it('requires the CSRF token on state-changing requests', async () => {
    const u = await createUser(h.stores, 'Admin', '*');
    const c = new Client(h.apiUrl);
    await c.login(u.email, u.password);
    const csrf = c.csrf;
    c.csrf = '';
    expect((await c.req('POST', '/api/ws-ticket')).status).toBe(403);
    c.csrf = csrf;
    expect((await c.req('POST', '/api/ws-ticket')).status).toBe(200);
  });

  it('blocks requests from another website', async () => {
    const u = await createUser(h.stores, 'Admin', '*');
    const c = new Client(h.apiUrl);
    await c.login(u.email, u.password);
    expect((await c.req('POST', '/api/ws-ticket', undefined, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('forces a password change at first login before anything else works', async () => {
    const u = await createUser(h.stores, 'Admin', '*', { mustChange: true });
    const c = new Client(h.apiUrl);
    const r = await c.login(u.email, u.password);
    expect(r.json.mustChangePassword).toBe(true);
    expect((await c.req('GET', '/api/fleet')).json.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await c.req('POST', '/api/auth/change-password', { currentPassword: u.password, newPassword: 'short' })).status).toBe(400);
    const ok = await c.req('POST', '/api/auth/change-password', { currentPassword: u.password, newPassword: 'a-much-better-password' });
    expect(ok.status).toBe(200);
    expect(ok.json.mustChangePassword).toBe(false);
    expect((await c.req('GET', '/api/fleet')).status).toBe(200);
  });

  it('ends the session on logout', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const c = new Client(h.apiUrl);
    await c.login(u.email, u.password);
    const saved = c.cookie;
    expect((await c.req('POST', '/api/auth/logout')).status).toBe(200);
    c.cookie = saved;
    expect((await c.req('GET', '/api/auth/me')).status).toBe(401);
  });

  it('records logins in the audit log', async () => {
    const month = new Date().toISOString().slice(0, 7);
    const { entries } = await h.stores.audit.month(month);
    expect(entries.some((e) => e.action === 'Login' && e.result === 'ok')).toBe(true);
    expect(entries.some((e) => e.action === 'Login' && e.result === 'failed')).toBe(true);
  });
});

describe('WebSocket tickets', () => {
  it('refuses a connection without a valid ticket, and a ticket works once only', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const c = new Client(h.apiUrl);
    await c.login(u.email, u.password);
    const { json } = await c.req('POST', '/api/ws-ticket');
    const open = (ticket: string) => new Promise<number | 'hello'>((ok) => {
      const ws = new WebSocket(`${h.apiUrl.replace('http', 'ws')}/api/ws?ticket=${ticket}`);
      ws.on('message', (m) => { if (JSON.parse(m.toString()).type === 'hello') { ws.close(); ok('hello'); } });
      ws.on('close', (code) => ok(code));
    });
    expect(await open(json.ticket)).toBe('hello');
    expect(await open(json.ticket)).toBe(4401);
    expect(await open('made-up')).toBe(4401);
  });
});

describe('every Phase 1 route, as every role, from a right and a wrong site', () => {
  const routes = (deviceId: string) => [
    `/api/sites`, `/api/fleet`, `/api/network`, `/api/device-types`, `/api/devices/${deviceId}`,
    `/api/devices/${deviceId}/readings?metric=${deviceId === 'dev_bin' ? 'fill' : 'rpm'}&from=2026-01-01T00:00:00Z&to=2026-01-02T00:00:00Z`,
  ];

  for (const role of ['Admin', 'Operator', 'Viewer'] as Role[]) {
    it(`${role} limited to Bhimavaram sees only Bhimavaram`, async () => {
      const u = await createUser(h.stores, role, ['site_a']);
      const c = new Client(h.apiUrl);
      await c.login(u.email, u.password);
      for (const r of routes('dev_motor')) expect((await c.req('GET', r)).status, r).toBe(200);
      // Device at another site: not found, so its existence is not revealed.
      expect((await c.req('GET', '/api/devices/dev_bin')).status).toBe(404);
      expect((await c.req('GET', routes('dev_bin')[5]!)).status).toBe(404);
      const fleet = await c.req('GET', '/api/fleet');
      expect(fleet.json.devices.every((d: any) => d.siteId === 'site_a')).toBe(true);
      expect(fleet.json.sites.map((s: any) => s.id)).toEqual(['site_a']);
      const net = await c.req('GET', '/api/network');
      expect(net.json.sites.map((s: any) => s.id)).toEqual(['site_a']);
      // Filtering by a site you cannot see returns nothing rather than the other site's devices.
      expect((await c.req('GET', '/api/fleet?site=site_b')).json.devices).toEqual([]);
    });
  }

  it('signed-out requests get 401 on every protected route', async () => {
    const c = new Client(h.apiUrl);
    for (const r of routes('dev_motor')) expect((await c.req('GET', r)).status, r).toBe(401);
    expect((await c.req('POST', '/api/ws-ticket')).status).toBe(401);
  });

  it('live updates are only sent for allowed sites', async () => {
    const u = await createUser(h.stores, 'Viewer', ['site_b']);
    const c = new Client(h.apiUrl);
    await c.login(u.email, u.password);
    const { json } = await c.req('POST', '/api/ws-ticket');
    const ws = new WebSocket(`${h.apiUrl.replace('http', 'ws')}/api/ws?ticket=${json.ticket}`);
    const events: any[] = [];
    ws.on('message', (m) => events.push(JSON.parse(m.toString())));
    await waitFor(async () => events.some((e) => e.type === 'hello'));
    await h.publisher.publishAsync('devices/borewell-motor-01/telemetry', JSON.stringify({ values: { rpm: 900 } }));
    await h.publisher.publishAsync('devices/market-smart-dustbin-04/telemetry', JSON.stringify({ values: { fill: 33 } }));
    await waitFor(async () => events.some((e) => e.type === 'readings'));
    await new Promise((r) => setTimeout(r, 300));
    const ids = events.filter((e) => e.type === 'readings').flatMap((e) => e.items.map((i: any) => i.deviceId));
    expect(ids).toContain('dev_bin');
    expect(ids).not.toContain('dev_motor');
    ws.close();
  });
});

describe('configuration safety', () => {
  it('refuses simulated devices in production', async () => {
    const { loadConfig } = await import('../src/config.ts');
    expect(() => loadConfig({ APP_ENV: 'production', SIMULATOR_ENABLED: 'true' })).toThrow(/not allowed/);
    const prod = { APP_ENV: 'production', ORIGIN_VERIFY: 'v'.repeat(32) };
    expect(loadConfig(prod).simulatorEnabled).toBe(false);
    expect(loadConfig(prod).cookie).toEqual({ name: '__Host-kgp_session', secure: true });
  });
});
