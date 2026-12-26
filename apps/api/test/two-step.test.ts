/** Authenticator-app second step (scope USR-09), "sign out of all devices" and My profile (USR-10, USR-12). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { base32Encode, totpAt, verifyTotp } from '../src/domain/totp.ts';
import { Client, createUser, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  await signedIn(h, 'Admin', '*');
});
afterAll(async () => h?.stop());

const codeNow = (secret: string, offset = 0) => totpAt(secret, Math.floor(Date.now() / 30_000) + offset);

async function login(email: string, password: string) {
  const c = new Client(h.apiUrl);
  const r = await c.req('POST', '/api/auth/login', { email, password });
  if (r.status === 200) c.csrf = r.json.csrfToken;
  return { c, r };
}

describe('codes', () => {
  it('match the RFC 6238 test vector', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpAt(secret, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(secret, Math.floor(1111111109 / 30))).toBe('081804');
  });
  it('allow one step of clock drift, not more, and never the same step twice', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    const now = new Date(1111111109_000);
    const step = Math.floor(1111111109 / 30);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step - 2), now)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, step), now, step)).toBeNull();
    expect(verifyTotp(secret, 'abc123', now)).toBeNull();
  });
});

describe('second sign-in step', () => {
  it('is set up with a code, then asked for at every sign-in', async () => {
    const u = await createUser(h.stores, 'Operator', ['site_a']);
    const first = await login(u.email, u.password);
    expect(first.r.json.twoStep).toBe(false);
    const setup = await first.c.req('POST', '/api/auth/two-step/start');
    expect(setup.json.uri).toMatch(/^otpauth:\/\/totp\//);
    expect((await first.c.req('POST', '/api/auth/two-step/confirm', { code: '000000' })).status).toBe(400);
    const ok = await first.c.req('POST', '/api/auth/two-step/confirm', { code: codeNow(setup.json.secret) });
    expect(ok.json.twoStep).toBe(true);

    const second = await login(u.email, u.password);
    expect(second.r.status).toBe(202); // password right, no session yet
    expect(second.r.headers.get('set-cookie') ?? '').toBe('');
    const ch = second.r.json.challenge as string;
    expect((await second.c.req('POST', '/api/auth/login/second-step', { challenge: ch, code: '123456' })).status).toBe(401);
    const done = await second.c.req('POST', '/api/auth/login/second-step', { challenge: ch, code: codeNow(setup.json.secret, 1) });
    expect(done.status).toBe(200);
    // The challenge works once only.
    expect((await second.c.req('POST', '/api/auth/login/second-step', { challenge: ch, code: codeNow(setup.json.secret, 1) })).status).toBe(401);
  });

  it('can be made compulsory: until set up, nothing else is allowed', async () => {
    const admin = await signedIn(h, 'Admin', '*');
    const s = (await admin.client.req('GET', '/api/settings')).json;
    // The Admin must have the second step first, or they would lock themselves out.
    expect((await admin.client.req('PUT', '/api/settings', { alertEmails: s.alertEmails, requireTwoStep: true })).status).toBe(400);
    const own = await admin.client.req('POST', '/api/auth/two-step/start');
    await admin.client.req('POST', '/api/auth/two-step/confirm', { code: codeNow(own.json.secret) });
    expect((await admin.client.req('PUT', '/api/settings', { alertEmails: s.alertEmails, requireTwoStep: true })).status).toBe(200);
    try {
      const u = await createUser(h.stores, 'Viewer', '*');
      const { c, r } = await login(u.email, u.password);
      expect(r.json.mustSetUpTwoStep).toBe(true);
      expect((await c.req('GET', '/api/fleet')).status).toBe(403);
      const setup = await c.req('POST', '/api/auth/two-step/start');
      await c.req('POST', '/api/auth/two-step/confirm', { code: codeNow(setup.json.secret) });
      expect((await c.req('GET', '/api/fleet')).status).toBe(200);
      expect((await c.req('POST', '/api/auth/two-step/remove', { password: u.password })).status).toBe(400); // compulsory
    } finally {
      await admin.client.req('PUT', '/api/settings', { alertEmails: s.alertEmails, requireTwoStep: false });
    }
  });

  it('an Admin can reset it for someone who lost their phone', async () => {
    const admin = await signedIn(h, 'Admin', '*');
    const u = await createUser(h.stores, 'Operator', ['site_a']);
    await h.stores.users.setTotp(u.id, base32Encode(Buffer.from('abcdefghijabcdefghij')));
    const r = await admin.client.req('POST', `/api/manage/users/${u.id}/reset-two-step`);
    expect(r.json.user.twoStep).toBe(false);
    expect((await login(u.email, u.password)).r.status).toBe(200);
  });
});

describe('My profile', () => {
  it('lists my sessions and signs out every other device', async () => {
    const u = await createUser(h.stores, 'Viewer', '*');
    const a = await login(u.email, u.password);
    const b = await login(u.email, u.password);
    const list = (await a.c.req('GET', '/api/auth/sessions')).json.sessions as { current: boolean }[];
    expect(list.length).toBe(2);
    expect(list.filter((s) => s.current).length).toBe(1);
    expect((await a.c.req('POST', '/api/auth/sessions/sign-out-others')).json.signedOut).toBe(1);
    expect((await b.c.req('GET', '/api/auth/me')).status).toBe(401);
    expect((await a.c.req('GET', '/api/auth/me')).status).toBe(200);
  });

  it('records the last sign-in for the user list', async () => {
    const admin = await signedIn(h, 'Admin', '*');
    const u = await createUser(h.stores, 'Viewer', '*');
    await login(u.email, u.password);
    const users = (await admin.client.req('GET', '/api/manage/users')).json.users as { id: string; lastSignInAt?: string }[];
    expect(users.find((x) => x.id === u.id)?.lastSignInAt).toBeTruthy();
  });
});
