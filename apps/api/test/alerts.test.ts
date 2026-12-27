import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateReading, sweepOffline } from '../src/domain/alerts.ts';
import type { Device } from '../src/store/devices.ts';
import { createUser, signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
const at = new Date().toISOString();
const base = { expectedIntervalSec: 15, simulated: true, createdAt: at, network: 'WiFi' as const, commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false } };
const tank: Device = { ...base, id: 'd_tank', slug: 'tank-1', name: 'TANK-1', typeKey: 'tank', siteId: 'site_a' };
const tank2: Device = { ...base, id: 'd_tank2', slug: 'tank-2', name: 'TANK-2', typeKey: 'tank', siteId: 'site_a' };
const smoke: Device = { ...base, id: 'd_smoke', slug: 'smoke-1', name: 'SMOKE-1', typeKey: 'smoke_detector', siteId: 'site_b' };
const motor: Device = { ...base, id: 'd_motor', slug: 'motor-1', name: 'MOTOR-1', typeKey: 'motor', siteId: 'site_a' };

let t0 = Date.now();
const iso = (offsetSec: number) => new Date(t0 + offsetSec * 1000).toISOString();
const reading = (d: Device, values: Record<string, number | string>, offsetSec: number) => evaluateReading(h.alertDeps, d, values, iso(offsetSec));
const activeFor = async (deviceId: string) => (await h.stores.alerts.active()).filter((a) => a.deviceId === deviceId);
let admin: Awaited<ReturnType<typeof signedIn>>;
let emails: { siteA: string; siteB: string; viewer: string; optedOut: string };

beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: at });
  await h.stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: at });
  for (const d of [tank, tank2, smoke, motor]) await h.stores.devices.create(d);
  admin = await signedIn(h, 'Admin', '*');
  const siteA = await createUser(h.stores, 'Operator', ['site_a']);
  const siteB = await createUser(h.stores, 'Operator', ['site_b']);
  const viewer = await createUser(h.stores, 'Viewer', '*');
  const optedOut = await createUser(h.stores, 'Operator', '*');
  const u = (await h.stores.users.get(optedOut.id))!;
  await h.stores.users.update({ ...u, alertEmails: false });
  emails = { siteA: siteA.email, siteB: siteB.email, viewer: viewer.email, optedOut: optedOut.email };
});
afterAll(async () => h?.stop());

describe('limit alerts', () => {
  it('opens when a reading crosses the reference limit, emails the right people, and closes when back in range', async () => {
    await reading(tank, { level: 50 }, 0);
    expect(await activeFor('d_tank')).toHaveLength(0);
    await reading(tank, { level: 3 }, 5); // one stray reading does not raise an alert (scope ALT-02)
    expect(await activeFor('d_tank')).toHaveLength(0);
    await reading(tank, { level: 50 }, 8);
    await reading(tank, { level: 13 }, 11);
    expect(await activeFor('d_tank')).toHaveLength(0);
    await reading(tank, { level: 12 }, 15);
    const [a] = await activeFor('d_tank');
    expect(a).toMatchObject({ kind: 'limit', metric: 'level', direction: 'low', limit: 20, value: 12 });
    const mail = await waitFor(async () => (await h.stores.ephemeral.outbox()).find((m) => m.subject.includes('TANK-1')));
    expect(mail.subject).toBe('Alert: TANK-1: Water Level is low: 12 % (limit at least 20 %)');
    expect(mail.to).toContain(emails.siteA);
    expect(mail.to).toContain(admin.user.email);
    expect(mail.to).not.toContain(emails.siteB); // other site
    expect(mail.to).not.toContain(emails.viewer); // viewers cannot acknowledge
    expect(mail.to).not.toContain(emails.optedOut);
    expect(mail.text).toContain('http://localhost:5173/devices/d_tank');
    expect((await h.stores.alerts.get(a!.id))!.email).toBe('sent');

    await reading(tank, { level: 11 }, 30); // still low: no second alert, value tracked
    expect(await activeFor('d_tank')).toHaveLength(1);
    expect((await h.stores.alerts.get(a!.id))!.lastValue).toBe(11);
    await reading(tank, { level: 60 }, 45);
    expect(await activeFor('d_tank')).toHaveLength(0);
    expect((await h.stores.alerts.get(a!.id))!.resolvedAt).toBe(iso(45));
  });

  it('a message without the watched reading changes nothing', async () => {
    await reading(tank2, { level: 10 }, -15);
    await reading(tank2, { level: 10 }, 0);
    expect(await activeFor('d_tank2')).toHaveLength(1);
    await reading(tank2, { temp: 30 }, 15);
    expect(await activeFor('d_tank2')).toHaveLength(1);
    await reading(tank2, { level: 90 }, 30);
  });

  it('waits for the delay, and the quiet time stops repeats', async () => {
    t0 = Date.now() + 3600_000;
    const r = await admin.client.req('PUT', '/api/alert-rules/devices/d_motor', {
      limit: { metric: 'vibration', high: 4 }, enabled: true, delaySec: 30, cooldownMin: 10, email: false, offline: { enabled: true, email: false },
    });
    expect(r.status).toBe(200);
    await reading(motor, { vibration: 6 }, 0);
    await reading(motor, { vibration: 6 }, 15);
    expect(await activeFor('d_motor')).toHaveLength(0); // only 15 s so far
    await reading(motor, { vibration: 6 }, 30);
    const [a] = await activeFor('d_motor');
    expect(a!.email).toBe('off');
    await reading(motor, { vibration: 1 }, 45); // ends
    await reading(motor, { vibration: 6 }, 60);
    await reading(motor, { vibration: 6 }, 120);
    expect(await activeFor('d_motor')).toHaveLength(0); // inside the 10-minute quiet time
    await reading(motor, { vibration: 6 }, 45 + 601);
    expect(await activeFor('d_motor')).toHaveLength(1);
    await reading(motor, { vibration: 1 }, 700);
  });

  it('an Admin-changed limit applies to alerts and to what the fleet shows', async () => {
    t0 = Date.now() + 7200_000;
    let r = await admin.client.req('PUT', '/api/alert-rules/types/tank', {
      limit: { metric: 'level', low: 30 }, enabled: true, delaySec: 0, cooldownMin: 0, email: true, offline: { enabled: true, email: true },
    });
    expect(r.status).toBe(200);
    expect(r.json.types.find((x: { typeKey: string }) => x.typeKey === 'tank')).toMatchObject({ changed: true, limit: { metric: 'level', low: 30 } });
    await h.stores.devices.applyReading('d_tank', new Date().toISOString(), new Date().toISOString(), { level: 25 });
    h.clock.now = new Date();
    const dev = await admin.client.req('GET', '/api/devices/d_tank');
    expect(dev.json.device.limit).toEqual({ metric: 'level', low: 30 });
    expect(dev.json.device.outOfRange).toEqual([{ metric: 'level', direction: 'low' }]);
    await reading(tank, { level: 25 }, -15);
    await reading(tank, { level: 25 }, 0);
    expect(await activeFor('d_tank')).toHaveLength(1);
    r = await admin.client.req('DELETE', '/api/alert-rules/types/tank');
    expect(r.json.types.find((x: { typeKey: string }) => x.typeKey === 'tank')).toMatchObject({ changed: false, limit: { metric: 'level', low: 20 } });
    await reading(tank, { level: 25 }, 15); // 25 is fine against the reference 20
    expect(await activeFor('d_tank')).toHaveLength(0);
  });

  it('turning reading alerts off closes an open one', async () => {
    t0 = Date.now() + 9000_000;
    await reading(tank2, { level: 5 }, -15);
    await reading(tank2, { level: 5 }, 0);
    expect(await activeFor('d_tank2')).toHaveLength(1);
    await admin.client.req('PUT', '/api/alert-rules/devices/d_tank2', { enabled: false, delaySec: 0, cooldownMin: 0, email: true, offline: { enabled: true, email: true } });
    await reading(tank2, { level: 5 }, 15);
    expect(await activeFor('d_tank2')).toHaveLength(0);
    await admin.client.req('DELETE', '/api/alert-rules/devices/d_tank2');
  });

  it('refuses rules that make no sense', async () => {
    const r = await admin.client.req('PUT', '/api/alert-rules/types/tank', {
      limit: { metric: 'pump', low: 50, high: 10 }, enabled: true, delaySec: -1, cooldownMin: 0, email: true, offline: { enabled: true, email: true },
    });
    expect(r.status).toBe(400);
    expect(r.json.errors).toEqual(expect.arrayContaining([
      'Choose a reading that is a number.', 'The lowest value must be below the highest value.', 'The delay must be a whole number of seconds from 0 to 3600.',
    ]));
  });

  it('marks life-safety alerts and says the console is not an alarm system', async () => {
    t0 = Date.now() + 10_000_000;
    await reading(smoke, { smokeLevel: 80 }, -15);
    await reading(smoke, { smokeLevel: 80 }, 0);
    const list = await admin.client.req('GET', '/api/alerts?status=active');
    const a = list.json.alerts.find((x: { deviceId: string }) => x.deviceId === 'd_smoke');
    expect(a.lifeSafety).toBe(true);
    const mail = await waitFor(async () => (await h.stores.ephemeral.outbox()).find((m) => m.subject.includes('SMOKE-1')));
    expect(mail.text).toContain('does not replace a certified fire, smoke or gas alarm system');
    expect(mail.to).toContain(emails.siteB);
    expect(mail.to).not.toContain(emails.siteA);
  });

  it('does not email when alert emails are turned off in Settings', async () => {
    t0 = Date.now() + 11_000_000;
    await admin.client.req('PUT', '/api/settings', { alertEmails: false });
    await reading(tank, { level: 3 }, -15);
    await reading(tank, { level: 3 }, 0);
    const [a] = await activeFor('d_tank');
    expect((await h.stores.alerts.get(a!.id))!.email).toBe('off');
    await admin.client.req('PUT', '/api/settings', { alertEmails: true });
    await reading(tank, { level: 80 }, 15);
  });
});

describe('offline alerts', () => {
  it('opens when a device stops reporting and closes when it reports again', async () => {
    const old = new Date(Date.now() - 600_000).toISOString();
    await h.stores.devices.applyReading('d_tank2', old, old, { level: 50 });
    h.clock.now = new Date();
    expect(await sweepOffline(h.alertDeps)).toBeGreaterThanOrEqual(1);
    const off = (await activeFor('d_tank2')).find((a) => a.kind === 'offline');
    expect(off).toBeTruthy();
    expect(await sweepOffline(h.alertDeps)).toBe(0); // no duplicate
    await evaluateReading(h.alertDeps, tank2, { level: 50 }, new Date().toISOString());
    expect((await activeFor('d_tank2')).find((a) => a.kind === 'offline')).toBeUndefined();
  });

  it('a device that never reported is not "offline"', async () => {
    await h.stores.devices.create({ ...base, id: 'd_new', slug: 'new-1', name: 'NEW-1', typeKey: 'tank', siteId: 'site_a' });
    await sweepOffline(h.alertDeps);
    expect(await activeFor('d_new')).toHaveLength(0);
  });
});

describe('acknowledging', () => {
  it('needs a note, records who and when, and happens once', async () => {
    t0 = Date.now() + 12_000_000;
    await reading(tank, { level: 4 }, -15);
    await reading(tank, { level: 4 }, 0);
    const [a] = await activeFor('d_tank');
    const op = await signedIn(h, 'Operator', ['site_a']);
    expect((await op.client.req('POST', `/api/alerts/${a!.id}/ack`, { note: ' ' })).status).toBe(400);
    const r = await op.client.req('POST', `/api/alerts/${a!.id}/ack`, { note: 'Pump checked, inlet valve was closed' });
    expect(r.status).toBe(200);
    expect(r.json.alert).toMatchObject({ ackByName: expect.stringContaining('Operator'), ackNote: 'Pump checked, inlet valve was closed' });
    const again = await admin.client.req('POST', `/api/alerts/${a!.id}/ack`, { note: 'Me too' });
    expect(again.status).toBe(409);
    const { entries } = await h.stores.audit.month(new Date().toISOString().slice(0, 7));
    expect(entries.some((e) => e.action === 'Alert acknowledged' && e.reason === 'Pump checked, inlet valve was closed')).toBe(true);
    // An acknowledged alert stays active until the reading is back in range.
    const list = await op.client.req('GET', '/api/alerts?status=active');
    expect(list.json.alerts.some((x: { id: string }) => x.id === a!.id)).toBe(true);
    const unacked = await op.client.req('GET', '/api/alerts?status=unacknowledged');
    expect(unacked.json.alerts.some((x: { id: string }) => x.id === a!.id)).toBe(false);
    await reading(tank, { level: 80 }, 15);
  });

  it('a Viewer cannot acknowledge, and nobody sees other sites', async () => {
    t0 = Date.now() + 13_000_000;
    await reading(smoke, { smokeLevel: 2 }, 0);
    await reading(smoke, { smokeLevel: 90 }, 299_985);
    await reading(smoke, { smokeLevel: 90 }, 300_000);
    const [a] = await activeFor('d_smoke');
    const viewer = await signedIn(h, 'Viewer', '*');
    expect((await viewer.client.req('POST', `/api/alerts/${a!.id}/ack`, { note: 'Looked at it' })).status).toBe(403);
    const opA = await signedIn(h, 'Operator', ['site_a']);
    expect((await opA.client.req('POST', `/api/alerts/${a!.id}/ack`, { note: 'Looked at it' })).status).toBe(404);
    const list = await opA.client.req('GET', '/api/alerts?status=all');
    expect(list.json.alerts.every((x: { siteId: string }) => x.siteId === 'site_a')).toBe(true);
  });
});
