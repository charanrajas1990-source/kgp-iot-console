/** Points of the client's scope found missing in the check of 27 December 2026: 3.1, 5.2, 5.3, 1.5 and "Alert detail". */
import { istDayKey, istMonthKey } from '@kgp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { updateOutcome } from '../src/domain/alerts.ts';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => { h = await startHarness({ bridge: false }); await seedBasic(h.stores); });
afterAll(async () => h?.stop());

describe('needs attention (3.1)', () => {
  it('counts a device whose update failed, until the next update works', async () => {
    const a = await signedIn(h, 'Admin', '*');
    const now = new Date();
    await h.stores.devices.create({ id: 'okdev', slug: 'ok-dev', name: 'OK-DEV', typeKey: 'street_light', siteId: 'site_a', network: 'LTE', expectedIntervalSec: 60, commandMode: 'json', capabilities: { reboot: true, ota: true }, simulated: false, createdAt: now.toISOString() });
    const wanted = async () => (await a.client.req('GET', '/api/fleet?attention=1')).json.devices.map((d: { id: string }) => d.id);
    const before = (await a.client.req('GET', '/api/fleet')).json.counts.attention;
    expect(await wanted()).not.toContain('okdev');
    await updateOutcome(h.alertDeps, { deviceId: 'okdev', detail: 'no space' }, '1.0.2', false);
    expect(await wanted()).toContain('okdev');
    expect((await a.client.req('GET', '/api/fleet')).json.counts.attention).toBe(before + 1);
    const d = (await a.client.req('GET', '/api/devices/okdev')).json.device;
    expect(d.alert).toMatchObject({ kind: 'update', text: 'Update to 1.0.2 failed: no space' });

    const one = await a.client.req('GET', `/api/alerts/${d.alert.id}`);
    expect(one.json.alert).toMatchObject({ deviceId: 'okdev', kind: 'update' });
    expect(one.json.earlier).toEqual([]);
    const far = await signedIn(h, 'Viewer', ['site_b']);
    expect((await far.client.req('GET', `/api/alerts/${d.alert.id}`)).status).toBe(404);

    await updateOutcome(h.alertDeps, { deviceId: 'okdev' }, '1.0.2', true);
    expect(await wanted()).not.toContain('okdev');
  });
});

describe('audit log (5.2, 5.3)', () => {
  it('shows role and address, filters by days, and gives everything for Excel and PDF', async () => {
    const a = await signedIn(h, 'Admin', '*');
    await a.client.req('POST', '/api/manage/devices/okdev/archive', {});
    const today = istDayKey(new Date());
    const r = (await a.client.req('GET', `/api/manage/audit?from=${today}&to=${today}`)).json;
    const e = r.entries.find((x: { action: string }) => x.action === 'Device archived');
    expect(e).toMatchObject({ role: 'Admin', ip: '127.0.0.1', result: 'ok' });
    expect((await a.client.req('GET', '/api/manage/audit?from=2026-01-01&to=2026-01-31')).json.total).toBe(0);
    expect((await a.client.req('GET', '/api/manage/audit?from=2026-02-01&to=2026-01-01')).status).toBe(400);
    expect((await a.client.req('GET', '/api/manage/audit?from=2020-01-01&to=2026-01-01')).status).toBe(400);
    expect((await a.client.req('GET', '/api/manage/audit?from=2026-02-31')).status).toBe(400);
    const x = (await a.client.req('GET', `/api/manage/audit/export?month=${istMonthKey(new Date())}`)).json;
    expect(x.entries.length).toBeGreaterThan(0);
    const v = await signedIn(h, 'Viewer', '*');
    expect((await v.client.req('GET', '/api/manage/audit/export')).status).toBe(403);
    // An Operator gets only their own actions, in the file too.
    const o = await signedIn(h, 'Operator', '*');
    const own = (await o.client.req('GET', '/api/manage/audit/export')).json.entries;
    expect(own.every((y: { userId: string }) => y.userId === o.user.id)).toBe(true);
  });
});
