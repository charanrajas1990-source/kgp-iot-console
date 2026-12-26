import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
});
afterAll(async () => h?.stop());

describe('never remove the last Admin', () => {
  it('refuses to demote or turn off the only active Admin', async () => {
    const a = await signedIn(h, 'Admin', '*');
    const b = await signedIn(h, 'Admin', '*');
    // B is removed while A remains: allowed.
    expect((await a.client.req('PUT', `/api/manage/users/${b.user.id}`, { name: 'B', role: 'Viewer', siteIds: '*' })).status).toBe(200);
    // A is now the only Admin. A second Admin session (created directly) tries to remove A.
    const c = await signedIn(h, 'Admin', '*');
    expect((await c.client.req('POST', `/api/manage/users/${a.user.id}/disable`)).status).toBe(200);
    const last = await c.client.req('PUT', `/api/manage/users/${a.user.id}`, { name: 'A', role: 'Admin', siteIds: '*' });
    expect(last.status).toBe(200); // editing a turned-off Admin is fine
    expect(await h.stores.users.activeAdmins()).toBe(1);
    // c is the last active Admin; nobody can remove it, and it cannot remove itself.
    expect((await c.client.req('POST', `/api/manage/users/${c.user.id}/disable`)).status).toBe(409);
  });

  it('when two Admins remove each other at the same moment, exactly one succeeds', async () => {
    const before = await h.stores.users.activeAdmins();
    const x = await signedIn(h, 'Admin', '*');
    const y = await signedIn(h, 'Admin', '*');
    // Leave only x and y active.
    for (const u of await h.stores.users.list()) {
      if (u.role === 'Admin' && !u.disabledAt && u.id !== x.user.id && u.id !== y.user.id) {
        expect((await x.client.req('POST', `/api/manage/users/${u.id}/disable`)).status).toBe(200);
      }
    }
    expect(await h.stores.users.activeAdmins()).toBe(2);
    const [r1, r2] = await Promise.all([
      x.client.req('PUT', `/api/manage/users/${y.user.id}`, { name: 'Y', role: 'Operator', siteIds: '*' }),
      y.client.req('PUT', `/api/manage/users/${x.user.id}`, { name: 'X', role: 'Operator', siteIds: '*' }),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    expect(await h.stores.users.activeAdmins()).toBe(1);
    const admins = (await h.stores.users.list()).filter((u) => u.role === 'Admin' && !u.disabledAt);
    expect(admins).toHaveLength(1);
    expect(before).toBeGreaterThan(0);
  });
});
