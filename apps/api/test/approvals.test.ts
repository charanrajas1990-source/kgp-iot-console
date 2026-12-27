import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { expireApprovals } from '../src/domain/approvals.ts';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

type Signed = Awaited<ReturnType<typeof signedIn>>;
let h: Harness; let asker: Signed; let other: Signed; let viewer: Signed; let narrow: Signed;
const c = (s: Signed, reason = 'Needed for the new pump') => ({ password: s.user.password, reason });
const device = (slug: string, siteId = 'site_a') => ({ name: slug.toUpperCase(), slug, typeKey: 'motor', siteId, network: 'LTE', expectedIntervalSec: 15, commandMode: 'json', capabilities: { reboot: true } });
const add = (slug: string, siteId?: string) => asker.client.req('POST', '/api/manage/devices', { ...device(slug, siteId), confirm: c(asker) });
const approve = (s: Signed, id: string, password = s.user.password) => s.client.req('POST', `/api/approvals/${id}/approve`, { password });

beforeAll(async () => {
  h = await startHarness({ bridge: false, env: { APPROVALS: 'on' } });
  await seedBasic(h.stores);
  asker = await signedIn(h, 'Admin', '*');
  other = await signedIn(h, 'Admin', '*');
  narrow = await signedIn(h, 'Admin', ['site_b']);
  viewer = await signedIn(h, 'Viewer', '*');
}, 60_000);
afterAll(() => h.stop());

describe('approvals', () => {
  it('cannot be turned off outside a laptop', () => {
    expect(() => loadConfig({ APP_ENV: 'production', APPROVALS: 'off', ORIGIN_VERIFY: 'x'.repeat(40), WEB_ORIGIN: 'https://a.example' })).toThrow(/APPROVALS=off/);
  });

  it('a device is added only after another Admin agrees, and only once', async () => {
    expect((await asker.client.req('POST', '/api/manage/devices', { ...device('p-1'), confirm: { password: 'wrong', reason: 'because' } })).status).toBe(403);
    expect((await asker.client.req('POST', '/api/manage/devices', { ...device('p-1'), typeKey: 'nope', confirm: c(asker) })).status).toBe(400);
    const r = await add('p-1');
    expect(r.status).toBe(202);
    const a = r.json.approval;
    expect(a).toMatchObject({ status: 'pending', title: 'Add P-1', reason: 'Needed for the new pump', mine: true, mayDecide: false });
    expect(r.text).not.toContain(asker.user.password);
    expect(await h.stores.devices.idForSlug('p-1')).toBeFalsy();

    expect((await other.client.req('GET', '/api/notices')).json.approvals.map((x: any) => x.id)).toContain(a.id);
    expect((await asker.client.req('GET', '/api/notices')).json.approvals).toHaveLength(0);
    expect((await approve(asker, a.id)).status).toBe(403);
    expect((await approve(viewer, a.id)).status).toBe(403);
    expect((await viewer.client.req('GET', `/api/approvals/${a.id}`)).status).toBe(404);
    expect((await approve(narrow, a.id)).status).toBe(404); // not their location
    expect((await approve(other, a.id, 'wrong')).status).toBe(403);
    expect((await h.stores.approvals.get(a.id))!.status).toBe('pending');

    const both = await Promise.all([approve(other, a.id), approve(other, a.id)]);
    expect(both.map((x) => x.status).sort()).toEqual([200, 409]);
    expect(both.find((x) => x.status === 200)!.json.approval).toMatchObject({ status: 'approved', outcome: 'done' });
    expect(await h.stores.devices.idForSlug('p-1')).toBeTruthy();

    // the person who asked is told, until they have looked
    expect((await asker.client.req('GET', '/api/notices')).json.results.map((x: any) => x.id)).toContain(a.id);
    await asker.client.req('GET', `/api/approvals/${a.id}`);
    expect((await asker.client.req('GET', '/api/notices')).json.results).toHaveLength(0);
    const audit = await asker.client.req('GET', '/api/manage/audit');
    for (const w of ['Approval requested', 'Approval given', 'Approved action', 'Device added']) expect(audit.text).toContain(w);
  });

  it('a rejection needs a reason and nothing happens', async () => {
    const a = (await add('p-2')).json.approval;
    expect((await other.client.req('POST', `/api/approvals/${a.id}/reject`, { reason: ' ' })).status).toBe(400);
    const r = await other.client.req('POST', `/api/approvals/${a.id}/reject`, { reason: 'Wrong location' });
    expect(r.json.approval).toMatchObject({ status: 'rejected', decisionNote: 'Wrong location' });
    expect((await approve(other, a.id)).status).toBe(409);
    expect(await h.stores.devices.idForSlug('p-2')).toBeFalsy();
  });

  it('checks again when it is approved', async () => {
    const [a, b] = [(await add('p-3')).json.approval, (await add('p-3')).json.approval];
    expect((await approve(other, a.id)).json.approval.outcome).toBe('done');
    const second = (await approve(other, b.id)).json.approval;
    expect(second.outcome).toBe('failed');
    expect(second.outcomeText).toMatch(/already/i);
  });

  it('expires after 48 hours', async () => {
    const a = (await add('p-4')).json.approval;
    const now = h.clock.now;
    h.clock.now = new Date(now.getTime() + 48 * 3600_000 + 1000);
    await expireApprovals(h.alertDeps);
    expect((await h.stores.approvals.get(a.id))!.status).toBe('expired');
    h.clock.now = now;
    expect((await approve(other, a.id)).status).toBe(409);
  });

  it('covers deleting, importing, new users, role changes, group reboots and updates', async () => {
    const del = await asker.client.req('POST', '/api/manage/devices/dev_bin/delete', c(asker));
    expect([del.status, del.json.approval?.title]).toEqual([202, 'Delete MARKET-SMART-DUSTBIN-04']);
    expect(await h.stores.devices.getMeta('dev_bin')).toBeTruthy();
    expect((await approve(narrow, del.json.approval.id)).json.approval.outcome).toBe('done'); // it is their location
    expect(await h.stores.devices.getMeta('dev_bin')).toBeFalsy();

    const person = { name: 'New Person', email: 'new.person@example.test', role: 'Operator', siteIds: ['site_a'] };
    expect((await asker.client.req('POST', '/api/manage/users', person)).status).toBe(400); // password and reason first
    const u = await asker.client.req('POST', '/api/manage/users', { ...person, confirm: c(asker) });
    expect(u.status).toBe(202);
    expect(await h.stores.users.getByEmail(person.email)).toBeFalsy();
    const made = await approve(other, u.json.approval.id);
    expect(made.text).not.toMatch(/oneTimePassword/);
    const id = made.json.approval.outcomeId;

    const { email: _e, ...rest } = person;
    const name = await asker.client.req('PUT', `/api/manage/users/${id}`, { ...rest, name: 'New Name' });
    expect(name.status).toBe(200); // no approval without a role change
    const role = await asker.client.req('PUT', `/api/manage/users/${id}`, { ...rest, role: 'Admin', siteIds: '*', confirm: c(asker) });
    expect(role.status).toBe(202);
    expect((await h.stores.users.get(id))!.role).toBe('Operator');
    expect((await approve(other, role.json.approval.id)).json.approval.outcome).toBe('done');
    expect((await h.stores.users.get(id))!.role).toBe('Admin');

    const g = await asker.client.req('POST', '/api/reboots/scheduled', { at: new Date(h.clock.now.getTime() + 3600_000).toISOString(), confirm: c(asker) });
    expect([g.status, g.text]).toEqual([202, expect.stringContaining('Reboot many')]);
  });

  it('a single Admin may decide their own request, after asking', async () => {
    for (const u of await h.stores.users.list()) if (u.role === 'Admin' && u.id !== asker.user.id) await h.stores.users.update({ ...u, disabledAt: new Date().toISOString() });
    const a = (await add('p-9')).json.approval;
    expect(a.mayDecide).toBe(true);
    expect((await approve(asker, a.id)).json.approval.outcome).toBe('done');
  });
});
