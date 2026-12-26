/**
 * The four roles of the client's scope (section 6.1) with access by vendor company, location and
 * single device. Every check runs through the API, as a browser would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  const at = new Date().toISOString();
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: at });
  await h.stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: at });
  const base = { expectedIntervalSec: 15, commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false }, simulated: true, createdAt: at, network: 'WiFi' as const };
  // Lights in both towns belong to Surya Electricals; the water tank and dustbin to Jal Services.
  await h.stores.devices.create({ ...base, id: 'd_light_a', slug: 'light-a', name: 'LIGHT-A', typeKey: 'streetlight', siteId: 'site_a', vendor: 'Surya Electricals' });
  await h.stores.devices.create({ ...base, id: 'd_light_b', slug: 'light-b', name: 'LIGHT-B', typeKey: 'streetlight', siteId: 'site_b', vendor: 'surya electricals ' });
  await h.stores.devices.create({ ...base, id: 'd_tank_a', slug: 'tank-a', name: 'TANK-A', typeKey: 'tank', siteId: 'site_a', vendor: 'Jal Services' });
  await h.stores.devices.create({ ...base, id: 'd_bin_b', slug: 'bin-b', name: 'BIN-B', typeKey: 'dustbin', siteId: 'site_b' });
  await signedIn(h, 'Admin', '*');
});
afterAll(async () => h?.stop());

const fleetIds = async (c: Awaited<ReturnType<typeof signedIn>>['client']) =>
  ((await c.req('GET', '/api/fleet?pageSize=100')).json.devices as { id: string }[]).map((d) => d.id).sort();

describe('Vendor', () => {
  it('sees only its own company\'s devices, in every location, and nothing else even by address', async () => {
    const v = await signedIn(h, 'Vendor', [], { vendor: 'Surya Electricals' });
    expect(await fleetIds(v.client)).toEqual(['d_light_a', 'd_light_b']);
    expect((await v.client.req('GET', '/api/devices/d_light_b')).status).toBe(200);
    expect((await v.client.req('GET', '/api/devices/d_tank_a')).status).toBe(404);
    expect((await v.client.req('GET', '/api/devices/d_bin_b')).status).toBe(404);
    const net = (await v.client.req('GET', '/api/network')).json;
    expect(JSON.stringify(net)).not.toContain('TANK-A');
  });

  it('creates a co-owner and a Worker in its own company, and no other role', async () => {
    const v = await signedIn(h, 'Vendor', [], { vendor: 'Surya Electricals' });
    const mk = (role: string, extra: object = {}) => v.client.req('POST', '/api/manage/users', { name: `N ${role}`, email: `${role.toLowerCase()}${Math.random().toString(36).slice(2, 7)}@example.test`, role, siteIds: [], ...extra });
    const coOwner = await mk('Vendor', { vendor: 'Someone Else' });
    expect(coOwner.status).toBe(201);
    expect(coOwner.json.user.vendor).toBe('Surya Electricals'); // always the Vendor's own company
    expect((await mk('Operator', { deviceIds: ['d_light_a'] })).status).toBe(201);
    expect((await mk('Operator', { deviceIds: ['d_tank_a'] })).status).toBe(400); // another company's device
    expect((await mk('Operator', { siteIds: '*' })).status).toBe(400);
    expect((await mk('Admin')).status).toBe(400);
    expect((await mk('Viewer', { siteIds: ['site_a'] })).status).toBe(400);
  });

  it('manages only its own company\'s users', async () => {
    const v = await signedIn(h, 'Vendor', [], { vendor: 'Surya Electricals' });
    const other = await signedIn(h, 'Operator', ['site_a'], { vendor: 'Jal Services' });
    const ours = await signedIn(h, 'Operator', ['site_a'], { vendor: 'Surya Electricals' });
    const list = (await v.client.req('GET', '/api/manage/users')).json.users as { id: string }[];
    expect(list.some((u) => u.id === ours.user.id)).toBe(true);
    expect(list.some((u) => u.id === other.user.id)).toBe(false);
    expect((await v.client.req('POST', `/api/manage/users/${other.user.id}/disable`)).status).toBe(404);
    expect((await v.client.req('POST', `/api/manage/users/${ours.user.id}/disable`)).status).toBe(200);
    expect((await v.client.req('GET', '/api/settings')).status).toBe(403);
    expect((await v.client.req('GET', '/api/manage/devices')).status).toBe(403);
  });

  it('a Vendor without a company reaches nothing', async () => {
    const v = await signedIn(h, 'Vendor', '*');
    expect(await fleetIds(v.client)).toEqual([]);
    expect((await v.client.req('GET', '/api/manage/users')).status).toBe(403);
  });
});

describe('Operator (Worker)', () => {
  it('reaches its locations plus single assigned devices', async () => {
    const o = await signedIn(h, 'Operator', ['site_b'], { deviceIds: ['d_tank_a'] });
    expect(await fleetIds(o.client)).toEqual(['d_bin_b', 'd_light_b', 'd_tank_a']);
    expect((await o.client.req('GET', '/api/devices/d_light_a')).status).toBe(404);
  });

  it('a Worker under a vendor reaches only that company\'s devices at its locations', async () => {
    const o = await signedIn(h, 'Operator', ['site_a', 'site_b'], { vendor: 'Jal Services' });
    expect(await fleetIds(o.client)).toEqual(['d_tank_a']);
  });

  it('cannot reboot many devices or make users, and sees only its own actions in the audit log', async () => {
    const o = await signedIn(h, 'Operator', '*');
    expect((await o.client.req('GET', '/api/commands/reboot-candidates')).status).toBe(403);
    expect((await o.client.req('POST', '/api/manage/users', { name: 'X', email: 'x@example.test', role: 'Viewer', siteIds: '*' })).status).toBe(403);
    const entries = (await o.client.req('GET', '/api/manage/audit')).json.entries as { userId?: string }[];
    expect(entries.every((e) => e.userId === o.user.id)).toBe(true);
  });
});

describe('Viewer', () => {
  it('looks but never changes, and has no audit log', async () => {
    const v = await signedIn(h, 'Viewer', ['site_a']);
    expect(await fleetIds(v.client)).toEqual(['d_light_a', 'd_tank_a']);
    expect((await v.client.req('POST', '/api/devices/d_tank_a/commands', { action: 'on', password: 'x', reason: 'Testing' })).status).toBe(403);
    expect((await v.client.req('GET', '/api/manage/audit')).status).toBe(403);
  });
});

describe('Admin', () => {
  it('creates users of all four roles; a Vendor needs a company', async () => {
    const a = await signedIn(h, 'Admin', '*');
    const mk = (role: string, extra: object = {}) => a.client.req('POST', '/api/manage/users', { name: `N ${role}`, email: `a${Math.random().toString(36).slice(2, 8)}@example.test`, role, siteIds: '*', ...extra });
    expect((await mk('Admin')).status).toBe(201);
    expect((await mk('Vendor')).status).toBe(400);
    expect((await mk('Vendor', { vendor: 'Jal Services', phone: '+91 98765 43210' })).json.user.phone).toBe('+91 98765 43210');
    expect((await mk('Operator', { siteIds: ['site_a'] })).status).toBe(201);
    expect((await mk('Viewer')).status).toBe(201);
    const opts = (await a.client.req('GET', '/api/manage/users/options')).json;
    expect(opts.roles).toEqual(['Admin', 'Vendor', 'Operator', 'Viewer']);
    expect(opts.vendors).toEqual(['Jal Services', 'Surya Electricals']);
  });
});
