import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { csvCell } from '../src/domain/audit-log.ts';
import { Client, seedBasic, signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
let admin: Client;
let adminPassword = '';
beforeAll(async () => {
  h = await startHarness();
  await seedBasic(h.stores);
  const s = await signedIn(h, 'Admin', '*');
  admin = s.client;
  adminPassword = s.user.password;
});
afterAll(async () => h?.stop());

const dev = (o: Record<string, unknown> = {}) => ({
  name: 'NEW-TANK-01', typeKey: 'tank', siteId: 'site_a', network: 'WiFi', expectedIntervalSec: 15,
  commandMode: 'legacy', capabilities: { reboot: false }, confirm: { password: adminPassword, reason: 'New device on site' }, ...o,
});

describe('device management', () => {
  it('adds a device with an ID taken from its name, and refuses a second device on the same topic', async () => {
    const r = await admin.req('POST', '/api/manage/devices', dev());
    expect(r.status).toBe(201);
    expect(r.json.device.slug).toBe('new-tank-01');
    expect(r.json.device.simulated).toBe(false);
    const again = await admin.req('POST', '/api/manage/devices', dev({ name: 'Another', slug: 'new-tank-01' }));
    expect(again.status).toBe(400);
    expect(again.json.errors[0]).toMatch(/already used/);
  });

  it('explains every invalid field in plain words', async () => {
    const r = await admin.req('POST', '/api/manage/devices', dev({ name: '<b>x</b>', slug: 'Bad Slug', typeKey: 'toaster', siteId: 'nope', expectedIntervalSec: 1 }));
    expect(r.status).toBe(400);
    expect(r.json.errors).toEqual(expect.arrayContaining([
      expect.stringMatching(/cannot contain/), expect.stringMatching(/device ID may use only/), expect.stringMatching(/device type/),
      expect.stringMatching(/interval/),
    ]));
  });

  it('edits a device, keeps its topic fixed, and moves it between sites', async () => {
    const { json } = await admin.req('POST', '/api/manage/devices', dev({ name: 'MOVE-ME' }));
    const id = json.device.id;
    expect((await admin.req('PUT', `/api/manage/devices/${id}`, dev({ name: 'MOVE-ME', slug: 'other-topic' }))).status).toBe(400);
    const r = await admin.req('PUT', `/api/manage/devices/${id}`, dev({ name: 'MOVED', siteId: 'site_b', expectedIntervalSec: 60, vendor: 'Acme' }));
    expect(r.status).toBe(200);
    expect(r.json.device).toMatchObject({ name: 'MOVED', slug: 'move-me', siteId: 'site_b', siteName: 'Palakollu', expectedIntervalSec: 60, vendor: 'Acme' });
    // The latest state moved with it: readings still arrive and show at the new site.
    await h.publisher.publishAsync('devices/move-me/telemetry', JSON.stringify({ values: { level: 44 } }));
    const fleet = await waitFor(async () => {
      const f = await admin.req('GET', '/api/fleet?site=site_b');
      const d = f.json.devices.find((x: any) => x.id === id);
      return d?.values.level === 44 ? d : undefined;
    });
    expect(fleet.siteName).toBe('Palakollu');
    expect((await admin.req('GET', '/api/fleet?site=site_a')).json.devices.some((x: any) => x.id === id)).toBe(false);
  });

  it('archives a device: hidden from the overview, history kept, messages go to Discovered; restore brings it back', async () => {
    const { json } = await admin.req('POST', '/api/manage/devices', dev({ name: 'ARCHIVE-ME' }));
    const id = json.device.id;
    await h.publisher.publishAsync('devices/archive-me/telemetry', JSON.stringify({ values: { level: 10 } }));
    await waitFor(async () => (await h.stores.devices.get(id))?.state.values.level === 10);
    expect((await admin.req('POST', `/api/manage/devices/${id}/archive`)).status).toBe(200);
    expect((await admin.req('POST', `/api/manage/devices/${id}/archive`)).status).toBe(409);
    expect((await admin.req('GET', '/api/fleet?q=archive-me')).json.total).toBe(0);
    await h.publisher.publishAsync('devices/archive-me/telemetry', JSON.stringify({ values: { level: 90 } }));
    await waitFor(async () => (await admin.req('GET', '/api/manage/discovered')).json.discovered.some((d: any) => d.slug === 'archive-me'));
    expect((await h.stores.devices.get(id))?.state.values.level).toBe(10);
    expect((await admin.req('POST', `/api/manage/devices/${id}/restore`)).status).toBe(200);
    expect((await admin.req('GET', '/api/manage/discovered')).json.discovered.some((d: any) => d.slug === 'archive-me')).toBe(false);
    expect((await admin.req('GET', '/api/fleet?q=archive-me')).json.total).toBe(1);
  });
});

describe('discovered devices', () => {
  it('lists an unknown topic with a suggested type, can ignore it, and adding the device takes it over at once', async () => {
    const body = { device: 'Pump House Motor', values: { voltage: 410, current: 7.9, rpm: 1450, vibration: 1.1, temp: 44, runHours: 3 } };
    await h.publisher.publishAsync('devices/pump-house-motor/telemetry', JSON.stringify(body));
    const found = await waitFor(async () => (await admin.req('GET', '/api/manage/discovered')).json.discovered.find((d: any) => d.slug === 'pump-house-motor'));
    expect(found).toMatchObject({ status: 'new', suggestedType: 'motor', suggestedName: 'Pump House Motor', topic: 'devices/pump-house-motor/telemetry' });
    expect((await admin.req('POST', '/api/manage/discovered/pump-house-motor/ignore')).status).toBe(200);
    expect((await admin.req('GET', '/api/manage/discovered')).json.discovered.find((d: any) => d.slug === 'pump-house-motor').status).toBe('ignored');
    expect((await admin.req('POST', '/api/manage/discovered/never-seen/ignore')).status).toBe(404);

    const add = await admin.req('POST', '/api/manage/devices', dev({ name: 'PUMP-HOUSE-MOTOR', slug: 'pump-house-motor', typeKey: 'motor', network: 'LTE' }));
    await h.publisher.publishAsync('devices/pump-house-motor/telemetry', JSON.stringify({ values: { rpm: 1400 } }));
    await waitFor(async () => (await h.stores.devices.get(add.json.device.id))?.state.values.rpm === 1400);
    expect((await admin.req('GET', '/api/manage/discovered')).json.discovered.some((d: any) => d.slug === 'pump-house-motor')).toBe(false);
  });
});

describe('JSON import and export', () => {
  it('checks every row in a dry run and saves nothing when a row is wrong', async () => {
    const file = {
      format: 'kgp-console-devices', version: 1,
      devices: [
        { name: 'IMP-ONE', type: 'tank', site: 'bhimavaram', network: 'WiFi' },
        { name: 'IMP-TWO', type: 'toaster', site: 'Bhimavaram', network: 'LTE' },
        { name: 'IMP-THREE', type: 'motor', site: 'Nowhere', network: 'LTE' },
        { name: 'IMP-ONE', type: 'tank', site: 'Bhimavaram', network: 'WiFi' },
        { name: 'X', slug: 'borewell-motor-01', type: 'motor', site: 'Bhimavaram', network: 'LTE' },
      ],
    };
    for (const dryRun of [true, false]) {
      const r = await admin.req('POST', '/api/manage/devices/import', { dryRun, file });
      expect(r.status).toBe(200);
      expect(r.json).toMatchObject({ total: 5, valid: 1, created: 0 });
      expect(r.json.rows[1].errors[0]).toMatch(/device type/);
      expect(r.json.rows[2].errors[0]).toMatch(/Unknown site "Nowhere"/);
      expect(r.json.rows[3].errors[0]).toMatch(/appears twice/);
      expect(r.json.rows[4].errors[0]).toMatch(/already used/);
    }
    expect(await h.stores.devices.idForSlug('imp-one')).toBeNull();
  });

  it('imports a clean file, and the export reads back in the same format', async () => {
    const tpl = await admin.req('GET', '/api/manage/devices/template');
    expect(tpl.json.format).toBe('kgp-console-devices');
    const file = { ...tpl.json, devices: [
      { name: 'IMP-TANK', type: 'tank', site: 'Bhimavaram', network: 'WiFi', intervalSeconds: 30 },
      { name: 'IMP-BIN', type: 'dustbin', site: 'Palakollu', network: 'LTE', vendor: 'BinCo', canReboot: true, commandMode: 'json' },
    ] };
    const r = await admin.req('POST', '/api/manage/devices/import', { dryRun: false, file, confirm: { password: adminPassword, reason: 'Bulk import' } });
    expect(r.json).toMatchObject({ dryRun: false, created: 2 });
    const exp = await admin.req('GET', '/api/manage/devices/export');
    expect(exp.headers.get('content-disposition')).toMatch(/attachment/);
    const bin = exp.json.devices.find((d: any) => d.slug === 'imp-bin');
    expect(bin).toEqual({ name: 'IMP-BIN', slug: 'imp-bin', type: 'dustbin', site: 'Palakollu', network: 'LTE', vendor: 'BinCo', intervalSeconds: 60, commandMode: 'json', canReboot: true });
  });

  it('refuses a file that is not a device file, or is too long', async () => {
    expect((await admin.req('POST', '/api/manage/devices/import', { dryRun: true, file: { devices: [] } })).status).toBe(400);
    const many = Array.from({ length: 501 }, (_, i) => ({ name: `D${i}`, type: 'tank', site: 'Bhimavaram', network: 'WiFi' }));
    expect((await admin.req('POST', '/api/manage/devices/import', { dryRun: true, file: { format: 'kgp-console-devices', version: 1, devices: many } })).status).toBe(400);
  });
});

describe('sites', () => {
  it('adds, renames and removes an empty site; refuses duplicates and non-empty sites', async () => {
    const r = await admin.req('POST', '/api/manage/sites', { name: 'Undi' });
    expect(r.status).toBe(201);
    expect((await admin.req('POST', '/api/manage/sites', { name: ' undi ' })).json.errors[0]).toMatch(/already exists/);
    const id = r.json.site.id;
    expect((await admin.req('PUT', `/api/manage/sites/${id}`, { name: 'Undi Town', order: 7 })).json.site).toMatchObject({ name: 'Undi Town', order: 7 });
    expect((await admin.req('POST', '/api/manage/sites', { name: 'Undi' })).status).toBe(201); // old name is free again
    expect((await admin.req('DELETE', '/api/manage/sites/site_a')).status).toBe(409);
    expect((await admin.req('DELETE', `/api/manage/sites/${id}`)).status).toBe(200);
    const list = await admin.req('GET', '/api/manage/sites');
    expect(list.json.sites.find((s: any) => s.id === 'site_a').deviceCount).toBeGreaterThan(0);
  });
});

describe('users', () => {
  it('adds a user with a one-time password that must be changed at first sign-in', async () => {
    const r = await admin.req('POST', '/api/manage/users', { name: 'Ravi Operator', email: 'Ravi@Example.test', role: 'Operator', siteIds: ['site_a'] });
    expect(r.status).toBe(201);
    expect(r.json.user).toMatchObject({ email: 'ravi@example.test', role: 'Operator', siteIds: ['site_a'], mustChangePassword: true });
    expect(JSON.stringify(r.json.user)).not.toMatch(/passwordHash/);
    const c = new Client(h.apiUrl);
    const login = await c.login('ravi@example.test', r.json.oneTimePassword);
    expect(login.json.mustChangePassword).toBe(true);
    expect((await c.req('GET', '/api/fleet')).status).toBe(403);
    expect((await admin.req('POST', '/api/manage/users', { name: 'Dup', email: 'ravi@example.test', role: 'Viewer', siteIds: '*' })).json.errors[0]).toMatch(/already exists/);
  });

  it('gives Admins every site, and requires a site for other roles', async () => {
    const r = await admin.req('POST', '/api/manage/users', { name: 'Site Admin', email: 'sa@example.test', role: 'Admin', siteIds: ['site_a'] });
    expect(r.json.user.siteIds).toBe('*');
    expect((await admin.req('POST', '/api/manage/users', { name: 'No Sites', email: 'ns@example.test', role: 'Viewer', siteIds: [] })).status).toBe(400);
    expect((await admin.req('POST', '/api/manage/users', { name: 'Bad Site', email: 'bs@example.test', role: 'Viewer', siteIds: ['site_zz'] })).status).toBe(400);
  });

  it('signs a user out everywhere, live connection included, when their role or sites change', async () => {
    const { client: v, user } = await signedIn(h, 'Viewer', '*');
    const { json } = await v.req('POST', '/api/ws-ticket');
    const closed = new Promise<number>((ok) => {
      const ws = new WebSocket(`${h.apiUrl.replace('http', 'ws')}/api/ws?ticket=${json.ticket}`);
      ws.on('close', (code) => ok(code));
    });
    await waitFor(async () => h.hub.size > 0);
    const r = await admin.req('PUT', `/api/manage/users/${user.id}`, { name: 'Viewer', role: 'Viewer', siteIds: ['site_b'] });
    expect(r.status).toBe(200);
    expect(await closed).toBe(4401);
    expect((await v.req('GET', '/api/fleet')).status).toBe(401);
  });

  it('turns an account off and on, and resets a password', async () => {
    const { client: v, user } = await signedIn(h, 'Viewer', '*');
    expect((await admin.req('POST', `/api/manage/users/${user.id}/disable`)).json.user.disabled).toBe(true);
    expect((await v.req('GET', '/api/fleet')).status).toBe(401);
    expect((await new Client(h.apiUrl).login(user.email, user.password)).status).toBe(403);
    await admin.req('POST', `/api/manage/users/${user.id}/enable`);
    const reset = await admin.req('POST', `/api/manage/users/${user.id}/reset-password`);
    expect(reset.json.oneTimePassword).toMatch(/^\w{4}-\w{4}-\w{4}-\w{4}$/);
    expect((await new Client(h.apiUrl).login(user.email, user.password)).status).toBe(401);
    expect((await new Client(h.apiUrl).login(user.email, reset.json.oneTimePassword)).json.mustChangePassword).toBe(true);
  });

  it('will not let an Admin turn themselves off or change their own role', async () => {
    const { client, user } = await signedIn(h, 'Admin', '*');
    expect((await client.req('POST', `/api/manage/users/${user.id}/disable`)).status).toBe(409);
    expect((await client.req('PUT', `/api/manage/users/${user.id}`, { name: 'Me', role: 'Viewer', siteIds: '*' })).status).toBe(409);
  });
});

describe('audit log', () => {
  it('records the changes above with who did them, filters them, and exports CSV safely', async () => {
    const r = await admin.req('GET', '/api/manage/audit?action=Device%20added');
    expect(r.status).toBe(200);
    expect(r.json.entries.length).toBeGreaterThan(0);
    expect(r.json.entries.every((e: any) => e.action === 'Device added' && e.userName)).toBe(true);
    expect(r.json.actions).toEqual(expect.arrayContaining(['Device added', 'User added', 'Site added', 'Devices imported', 'Password reset']));
    expect(JSON.stringify(r.json)).toMatch(/"ip":"127\.0\.0\.1"/); // scope 5.2: each entry shows the address it came from
    const csv = await admin.req('GET', '/api/manage/audit.csv?action=User%20added');
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csv.json).toMatch(/Time \(IST\)/);
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('-2+3')).toBe(`"'-2+3"`);
  });
});

describe('live messages', () => {
  it('shows recent raw messages with what happened to each, and rejected ones for 24 hours', { timeout: 15_000 }, async () => {
    await h.publisher.publishAsync('devices/ohss-overhead-tank/telemetry', JSON.stringify({ values: { level: 51 } }));
    await h.publisher.publishAsync('devices/ohss-overhead-tank/telemetry', 'not json at all');
    const r = await waitFor(async () => {
      h.clock.now = new Date(); // messages are stamped with the real time, which may be in a newer minute
      const x = await admin.req('GET', '/api/manage/messages?minutes=5');
      return x.json.messages.some((m: any) => m.result === 'rejected') && x.json.messages.some((m: any) => m.result === 'accepted') ? x : undefined;
    });
    expect(r.json.messages[0].id).toBeTruthy();
    expect(r.json.health.accepted).toBeGreaterThan(0);
    const only = await admin.req('GET', '/api/manage/messages?minutes=5&result=rejected');
    expect(only.json.messages.every((m: any) => m.result === 'rejected')).toBe(true);
    const rej = await admin.req('GET', '/api/manage/messages/rejected');
    expect(rej.json.messages.some((m: any) => m.body === 'not json at all')).toBe(true);
  });
});
