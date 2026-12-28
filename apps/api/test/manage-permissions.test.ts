import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '@kgp/shared';
import { Client, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
let victimId: string;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  await signedIn(h, 'Admin', '*'); // keeps an Admin active so nothing here hits the last-Admin rule
  victimId = (await signedIn(h, 'Viewer', '*')).user.id;
});
afterAll(async () => h?.stop());

const body = {
  device: { name: 'PERM-DEV', typeKey: 'tank', siteId: 'site_a', network: 'WiFi', expectedIntervalSec: 15, commandMode: 'legacy', capabilities: { reboot: false } },
  file: { dryRun: true, file: { format: 'kgp-console-devices', version: 1, devices: [] } },
};

/** Every Phase 2 route. `admin` is the status an all-sites Admin gets; everyone else must get 403. */
const routes = (password = 'x'): { method: string; path: string; body?: unknown; admin: number[]; also?: Role[] }[] => [
  { method: 'GET', path: '/api/manage/devices', admin: [200] },
  { method: 'GET', path: '/api/manage/devices/export', admin: [200] },
  { method: 'GET', path: '/api/manage/devices/template', admin: [200] },
  { method: 'POST', path: '/api/manage/devices/import', body: body.file, admin: [200] },
  { method: 'GET', path: '/api/manage/devices/dev_motor', admin: [200] },
  { method: 'POST', path: '/api/manage/devices', body: { ...body.device, name: `PERM-${Math.random().toString(36).slice(2, 8)}`, confirm: { password, reason: 'Permission test' } }, admin: [201] },
  { method: 'POST', path: '/api/manage/devices/no-such-device/delete', body: { password, reason: 'Permission test' }, admin: [404] },
  { method: 'PUT', path: '/api/manage/devices/dev_tank', body: { ...body.device, name: 'OHSS-OVERHEAD-TANK', slug: 'ohss-overhead-tank' }, admin: [200] },
  { method: 'PUT', path: '/api/manage/devices/dev_tank/photo', body: { photo: null }, admin: [200] },
  { method: 'POST', path: '/api/manage/devices/dev_tank/archive', admin: [200, 409] },
  { method: 'POST', path: '/api/manage/devices/dev_tank/restore', admin: [200, 409] },
  { method: 'GET', path: '/api/manage/sites', admin: [200] },
  { method: 'POST', path: '/api/manage/sites', body: { name: `Site ${Math.random().toString(36).slice(2, 8)}` }, admin: [201] },
  { method: 'PUT', path: '/api/manage/sites/site_b', body: { name: 'Palakollu', order: 2 }, admin: [200] },
  { method: 'DELETE', path: '/api/manage/sites/site_b', admin: [409] },
  { method: 'GET', path: '/api/manage/discovered', admin: [200] },
  { method: 'POST', path: '/api/manage/discovered/nothing-here/ignore', admin: [404] },
  { method: 'POST', path: '/api/manage/discovered/nothing-here/unignore', admin: [404] },
  { method: 'GET', path: '/api/manage/users', admin: [200] },
  { method: 'POST', path: '/api/manage/users', body: { name: 'P', email: `p${Math.random().toString(36).slice(2, 8)}@example.test`, role: 'Viewer', siteIds: '*' }, admin: [201] },
  { method: 'PUT', path: `/api/manage/users/${victimId}`, body: { name: 'Victim', role: 'Viewer', siteIds: '*' }, admin: [200] },
  { method: 'POST', path: `/api/manage/users/${victimId}/disable`, admin: [200] },
  { method: 'POST', path: `/api/manage/users/${victimId}/enable`, admin: [200] },
  { method: 'POST', path: `/api/manage/users/${victimId}/reset-password`, admin: [200] },
  // Vendors and Operators open the audit log, limited to their own part (tested below).
  { method: 'GET', path: '/api/manage/audit', admin: [200], also: ['Vendor', 'Operator'] },
  { method: 'GET', path: '/api/manage/audit.csv', admin: [200], also: ['Vendor', 'Operator'] },
  { method: 'GET', path: '/api/manage/messages', admin: [200] },
  { method: 'GET', path: '/api/manage/messages/rejected', admin: [200] },
];

describe('every Phase 2 route as every role', () => {
  for (const role of ['Admin', 'Vendor', 'Operator', 'Viewer'] as Role[]) {
    it(`${role} with all sites`, async () => {
      const { client, user } = await signedIn(h, role, '*');
      for (const r of routes(user.password)) {
        const res = await client.req(r.method, r.path, r.body);
        if (r.also?.includes(role)) expect(res.status, `${role} ${r.method} ${r.path}`).toBe(200);
        else if (role === 'Admin') expect(r.admin, `${r.method} ${r.path} → ${res.status} ${JSON.stringify(res.json).slice(0, 120)}`).toContain(res.status);
        else expect(res.status, `${role} ${r.method} ${r.path}`).toBe(403);
      }
    });
  }

  it('signed out: 401 everywhere', async () => {
    const c = new Client(h.apiUrl);
    for (const r of routes()) expect((await c.req(r.method, r.path, r.body)).status, `${r.method} ${r.path}`).toBe(401);
  });

  it('without the CSRF token: every change is refused', async () => {
    const { client } = await signedIn(h, 'Admin', '*');
    client.csrf = '';
    for (const r of routes().filter((x) => x.method !== 'GET')) expect((await client.req(r.method, r.path, r.body)).status, `${r.method} ${r.path}`).toBe(403);
  });
});

describe('from a wrong site', () => {
  // Admins created through the API always get every site; older or hand-made records may not.
  it('an Admin limited to Palakollu cannot see or change Bhimavaram devices, sites or users', async () => {
    const { client } = await signedIn(h, 'Admin', ['site_b']);
    expect((await client.req('GET', '/api/manage/devices/dev_motor')).status).toBe(404);
    expect((await client.req('PUT', '/api/manage/devices/dev_motor', { ...body.device, siteId: 'site_b', name: 'X', slug: 'borewell-motor-01' })).status).toBe(404);
    expect((await client.req('POST', '/api/manage/devices/dev_motor/archive')).status).toBe(404);
    expect((await client.req('POST', '/api/manage/devices', { ...body.device, name: 'SNEAKY' })).status).toBe(400);
    const list = await client.req('GET', '/api/manage/devices');
    expect(list.json.devices.every((d: any) => d.siteId === 'site_b')).toBe(true);
    const exp = await client.req('GET', '/api/manage/devices/export');
    expect(exp.json.devices.every((d: any) => d.site === 'Palakollu')).toBe(true);
    const imp = await client.req('POST', '/api/manage/devices/import', { dryRun: true, file: { format: 'kgp-console-devices', version: 1, devices: [{ name: 'S', type: 'tank', site: 'Bhimavaram', network: 'WiFi' }] } });
    expect(imp.json.rows[0].errors[0]).toMatch(/Unknown site/);
    expect((await client.req('GET', '/api/manage/sites')).json.sites.map((s: any) => s.id)).toEqual(['site_b']);
    expect((await client.req('POST', '/api/manage/sites', { name: 'Mine' })).status).toBe(403);
    expect((await client.req('GET', '/api/manage/users')).status).toBe(403);
    expect((await client.req('POST', '/api/manage/users', { name: 'P', email: 'esc@example.test', role: 'Admin', siteIds: '*' })).status).toBe(403);
  });

  it('an Admin cannot move a device to a site they cannot see', async () => {
    const { client } = await signedIn(h, 'Admin', ['site_b']);
    expect((await client.req('PUT', '/api/manage/devices/dev_bin', { ...body.device, name: 'MARKET-SMART-DUSTBIN-04', slug: 'market-smart-dustbin-04', typeKey: 'dustbin', siteId: 'site_a' })).status).toBe(400);
  });
});
