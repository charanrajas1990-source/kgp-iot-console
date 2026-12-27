/** Scope 1.7–1.10 end to end: schedules, scheduled reboots, reporting speeds, Live view, rules. */
import { istDate } from '@kgp/shared';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { evaluateRules, runIntervals, runRuleFollowUps, runScheduledReboots, runSchedules, type AutomationDeps } from '../src/domain/automation.ts';
import type { AlertDeps } from '../src/domain/alerts.ts';
import type { Device } from '../src/store/devices.ts';
import { signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
let deps: AutomationDeps & AlertDeps;
let fake: MqttClient;
let got: { slug: string; body: Record<string, any>; retain: boolean }[] = [];
let admin: Awaited<ReturnType<typeof signedIn>>;
let vendor: typeof admin;
let other: typeof admin;
let op: typeof admin;
let viewer: typeof admin;

const created = new Date().toISOString();
const base = { expectedIntervalSec: 15, simulated: true, createdAt: created, siteId: 'site_a', network: 'LTE' as const, commandMode: 'json' as const, capabilities: { reboot: true, ota: false } };
const devices: Device[] = [
  { ...base, id: 'd_l1', slug: 'light-1', name: 'LIGHT-1', typeKey: 'street_light', vendor: 'Acme' },
  { ...base, id: 'd_l2', slug: 'light-2', name: 'LIGHT-2', typeKey: 'street_light' },
  { ...base, id: 'd_l3', slug: 'light-3', name: 'LIGHT-3', typeKey: 'street_light', siteId: 'site_b' },
  { ...base, id: 'd_motor', slug: 'motor-1', name: 'MOTOR-1', typeKey: 'motor' },
  { ...base, id: 'd_tank', slug: 'tank-1', name: 'TANK-1', typeKey: 'tank' },
];
const all = [0, 1, 2, 3, 4, 5, 6];
const ist = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16);
const confirmBy = (u: typeof admin, reason = 'Asked by the panchayat') => ({ password: u.user.password, reason });
const online = async (...ids: string[]) => { for (const id of ids) await h.stores.devices.applyReading(id, h.clock.now.toISOString(), h.clock.now.toISOString(), { temp: 30 }); };
const move = (ms: number) => { h.clock.now = new Date(h.clock.now.getTime() + ms); };
const to = (slug: string, action?: string) => got.filter((m) => m.slug === slug && (!action || m.body.action === action));
/** Waits until no command to the device is open, so the next one is not refused as "busy". */
const idle = (id: string) => waitFor(async () => { const l = await h.stores.commands.forDevice(id, 1); return !l[0] || !['sending', 'waiting'].includes(l[0].status); });
const night = (o: Record<string, unknown> = {}) => ({ name: 'Night lights', target: { kind: 'type', typeKey: 'street_light', siteId: 'site_a' }, days: all, on: { kind: 'fixed', time: '18:00' }, off: { kind: 'fixed', time: '06:00' }, exceptions: [], enabled: true, ...o });

beforeAll(async () => {
  h = await startHarness();
  deps = { ...h.commandDeps, ...h.alertDeps } as AutomationDeps & AlertDeps;
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: created, lat: 16.5449, lng: 81.5212 });
  await h.stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: created });
  for (const d of devices) await h.stores.devices.create(d);
  fake = await mqtt.connectAsync(h.mqttUrl);
  fake.on('message', (topic, buf, packet) => {
    const slug = topic.split('/')[1]!;
    const body = JSON.parse(buf.toString());
    got.push({ slug, body, retain: packet.retain });
    void fake.publishAsync(`devices/${slug}/status`, JSON.stringify({ commandId: body.commandId, result: 'ok' }));
  });
  await fake.subscribeAsync('devices/+/command');
  [admin, vendor, other, op, viewer] = await Promise.all([
    signedIn(h, 'Admin', '*'), signedIn(h, 'Vendor', '*', { vendor: 'Acme' }), signedIn(h, 'Vendor', '*', { vendor: 'Zeta' }), signedIn(h, 'Operator', ['site_a']), signedIn(h, 'Viewer', ['site_a']),
  ]) as [typeof admin, typeof admin, typeof admin, typeof admin, typeof admin];
}, 60_000);
afterAll(async () => { await fake?.endAsync(); await h?.stop(); });
beforeEach(() => { got = []; });

describe('schedules', () => {
  let id = '';
  it('needs the role, the password and valid times', async () => {
    for (const u of [op, viewer]) expect((await u.client.req('POST', '/api/schedules', { ...night(), confirm: confirmBy(u) })).status).toBe(403);
    expect((await admin.client.req('POST', '/api/schedules', { ...night({ days: [] }), confirm: confirmBy(admin) })).status).toBe(400);
    expect((await admin.client.req('POST', '/api/schedules', { ...night(), confirm: { password: 'no', reason: 'Trying' } })).status).toBe(403);
    expect((await admin.client.req('POST', '/api/schedules', { ...night({ target: { kind: 'type', typeKey: 'water_quality' } }), confirm: confirmBy(admin) })).json.errors[0]).toMatch(/readings only/);
    expect(await h.stores.schedules.list()).toHaveLength(0);
  });

  it('sends the times to online devices, then switches ON once at the time, without changing the mode', async () => {
    await online('d_l1');
    const on = new Date(h.clock.now.getTime() + 2 * 60_000);
    const r = await admin.client.req('POST', '/api/schedules', { ...night({ on: { kind: 'fixed', time: ist(on) }, off: { kind: 'fixed', time: ist(new Date(on.getTime() + 3_600_000)) } }), confirm: confirmBy(admin) });
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ sentTo: 1, notSent: 1 });
    id = r.json.id;
    await waitFor(async () => to('light-1', 'schedule')[0]);
    await idle('d_l1');
    expect(await runSchedules(deps)).toBe(0); // not yet
    move(150_000);
    await online('d_l1', 'd_l3');
    expect(await runSchedules(deps)).toBe(1);
    expect(await runSchedules(deps)).toBe(0); // once only
    const m = await waitFor(async () => to('light-1', 'on')[0]);
    expect(m.body.keepMode).toBe(true);
    expect(m.retain).toBe(false);
    expect(to('light-2')).toHaveLength(0); // offline: never sent, never queued
    expect(to('light-3')).toHaveLength(0); // another site
    expect((await h.stores.devices.get('d_l1'))!.state.mode ?? 'auto').toBe('auto');
  });

  it('leaves a device in Manual alone, and saving late switches nothing', async () => {
    await idle('d_l1');
    move(5 * 60_000);
    await online('d_l1', 'd_l2');
    const late = new Date(h.clock.now.getTime() - 2 * 60_000);
    await admin.client.req('PUT', `/api/schedules/${id}`, { ...night({ on: { kind: 'fixed', time: ist(late) }, off: { kind: 'fixed', time: ist(new Date(late.getTime() + 3_600_000)) } }), confirm: confirmBy(admin) });
    expect(await runSchedules(deps)).toBe(0);
    await idle('d_l1'); await idle('d_l2');
    const man = await op.client.req('POST', '/api/devices/d_l2/commands', { action: 'off', password: op.user.password, reason: 'Repair work' });
    expect(man.status).toBe(201);
    await waitFor(async () => (await h.stores.devices.get('d_l2'))!.state.mode === 'off');
    move(58 * 60_000 + 30_000); // the OFF moment
    await online('d_l1', 'd_l2');
    got = [];
    expect(await runSchedules(deps)).toBe(1);
    await waitFor(async () => to('light-1', 'off')[0]);
    expect(to('light-2')).toHaveLength(0);
  });

  it('shows people only what reaches their devices, and a Vendor cannot change another\'s', async () => {
    const own = await vendor.client.req('POST', '/api/schedules', { ...night({ name: 'Acme lights', target: { kind: 'type', typeKey: 'street_light' } }), confirm: confirmBy(vendor) });
    expect(own.status).toBe(201);
    expect((await other.client.req('GET', '/api/schedules')).json.schedules).toHaveLength(0);
    expect((await vendor.client.req('PUT', `/api/schedules/${id}`, { ...night(), confirm: confirmBy(vendor) })).status).toBe(403);
    expect((await other.client.req('POST', `/api/schedules/${own.json.id}/delete`, { confirm: confirmBy(other) })).status).toBe(403);
    const seen = (await viewer.client.req('GET', '/api/schedules')).json;
    expect(seen.mayEdit).toBe(false);
    const cal = (await admin.client.req('GET', '/api/schedules/calendar?month=2027-01')).json.days;
    expect(cal).toHaveLength(31);
    expect(cal[5].items.length).toBeGreaterThan(0);
    expect((await admin.client.req('POST', `/api/schedules/${id}/delete`, { confirm: confirmBy(admin) })).status).toBe(200);
  });
});

describe('scheduled reboots', () => {
  const at = () => new Date(h.clock.now.getTime() + 10 * 60_000).toISOString();
  it('runs at its time, and a cancelled one does not', async () => {
    const a = await op.client.req('POST', '/api/reboots/scheduled', { deviceId: 'd_motor', at: at(), confirm: confirmBy(op) });
    expect(a.status).toBe(201);
    const b = await admin.client.req('POST', '/api/reboots/scheduled', { typeKey: 'tank', at: at(), confirm: confirmBy(admin) });
    expect((await op.client.req('POST', `/api/reboots/scheduled/${b.json.reboot.id}/cancel`, { confirm: confirmBy(op) })).status).toBe(403);
    expect((await admin.client.req('POST', `/api/reboots/scheduled/${b.json.reboot.id}/cancel`, { confirm: confirmBy(admin) })).status).toBe(200);
    expect(await runScheduledReboots(deps)).toBe(0);
    move(11 * 60_000);
    await online('d_motor', 'd_tank');
    expect(await runScheduledReboots(deps)).toBe(1);
    await waitFor(async () => to('motor-1', 'reboot')[0]);
    expect(to('tank-1')).toHaveLength(0);
    const list = (await admin.client.req('GET', '/api/reboots/scheduled')).json.reboots;
    expect(list.map((r: { status: string }) => r.status).sort()).toEqual(['cancelled', 'done']);
  });
  it('refuses a Viewer, a group from an Operator, the past, and a device of another site', async () => {
    expect((await viewer.client.req('POST', '/api/reboots/scheduled', { deviceId: 'd_motor', at: at(), confirm: confirmBy(viewer) })).status).toBe(403);
    expect((await op.client.req('POST', '/api/reboots/scheduled', { siteId: 'site_a', at: at(), confirm: confirmBy(op) })).status).toBe(403);
    expect((await op.client.req('POST', '/api/reboots/scheduled', { deviceId: 'd_l3', at: at(), confirm: confirmBy(op) })).status).toBe(404);
    expect((await admin.client.req('POST', '/api/reboots/scheduled', { deviceId: 'd_motor', at: created, confirm: confirmBy(admin) })).status).toBe(400);
  });
});

describe('reporting speeds and Live view', () => {
  it('only an Admin changes a type; its devices follow and are told when the window changes', async () => {
    const now = h.clock.now;
    const plan = { liveSec: 20, idleSec: 600, liveFrom: ist(new Date(now.getTime() - 3_600_000)), liveTo: ist(new Date(now.getTime() + 5 * 60_000)) };
    expect((await op.client.req('PUT', '/api/intervals/tank', { plan, confirm: confirmBy(op) })).status).toBe(403);
    await online('d_tank'); await idle('d_tank');
    const r = await admin.client.req('PUT', '/api/intervals/tank', { plan, confirm: confirmBy(admin) });
    expect(r.json).toEqual({ updated: 1, sentTo: 1 });
    expect((await waitFor(async () => to('tank-1', 'interval')[0])).body.seconds).toBe(20);
    await idle('d_tank');
    expect(await runIntervals(deps)).toBe(0);
    move(6 * 60_000);
    await online('d_tank');
    expect(await runIntervals(deps)).toBe(1);
    expect((await waitFor(async () => to('tank-1', 'interval')[1])).body.seconds).toBe(600);
  });
  it('Live view asks for a reading every 5 seconds for a while, not from a Viewer', async () => {
    await idle('d_tank'); await online('d_tank');
    expect((await viewer.client.req('POST', '/api/devices/d_tank/live-view', { minutes: 5 })).status).toBe(403);
    expect((await op.client.req('POST', '/api/devices/d_l3/live-view', { minutes: 5 })).status).toBe(404);
    expect((await op.client.req('POST', '/api/devices/d_tank/live-view', { minutes: 5 })).status).toBe(200);
    expect((await waitFor(async () => to('tank-1', 'interval')[0])).body).toMatchObject({ seconds: 5, forSec: 300 });
  });
});

describe('automation rules', () => {
  const metric = 'level';
  const tank = devices[4]!;
  const reading = async (v: number) => { await online('d_tank', 'd_motor'); await evaluateRules(deps, tank, { [metric]: v }, h.clock.now.toISOString()); };
  const full = (o: Record<string, unknown> = {}) => ({ name: 'Tank full', enabled: true, deviceId: 'd_tank', metric, op: '>=', value: 95, forSec: 60, cooldownSec: 300, action: { kind: 'command', deviceId: 'd_motor', command: 'off', undoAfterMin: 10 }, ...o });
  let id = '';
  it('Admin and Vendor write rules for their own devices only', async () => {
    expect((await op.client.req('POST', '/api/automation/rules', { ...full(), confirm: confirmBy(op) })).status).toBe(403);
    expect((await viewer.client.req('GET', '/api/automation/rules')).status).toBe(403);
    expect((await vendor.client.req('POST', '/api/automation/rules', { ...full(), confirm: confirmBy(vendor) })).status).toBe(400);
    const r = await admin.client.req('POST', '/api/automation/rules', { ...full(), confirm: confirmBy(admin) });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    id = r.json.rule.id;
    expect((await other.client.req('GET', `/api/automation/rules/${id}/runs`)).status).toBe(404);
  });
  it('waits its time, runs once, keeps history, and switches back', async () => {
    await idle('d_motor');
    await reading(97);
    move(30_000); await reading(98);
    expect(to('motor-1')).toHaveLength(0);
    move(31_000); await reading(98);
    await waitFor(async () => to('motor-1', 'off')[0]);
    move(400_000); await reading(99); // still full: same spell
    expect(to('motor-1', 'off')).toHaveLength(1);
    await idle('d_motor');
    move(300_000); await online('d_motor');
    expect(await runRuleFollowUps(deps)).toBe(1);
    await waitFor(async () => to('motor-1', 'on')[0]);
    const runs = (await admin.client.req('GET', `/api/automation/rules/${id}/runs`)).json.runs;
    expect(runs).toHaveLength(2);
    expect(runs.every((x: { result: string }) => x.result === 'ok')).toBe(true);
  });
  it('leaves a Manual device alone and says so', async () => {
    await idle('d_motor');
    await h.stores.devices.setMode('d_motor', 'on', h.clock.now.toISOString());
    move(400_000); await reading(50);
    await reading(97); move(61_000); await reading(97);
    expect(to('motor-1')).toHaveLength(0);
    const runs = (await admin.client.req('GET', `/api/automation/rules/${id}/runs`)).json.runs;
    expect(runs[0]).toMatchObject({ result: 'skipped' });
  });
  it('raises an alert that ends when the reading is right again', async () => {
    const r = await admin.client.req('POST', '/api/automation/rules', { ...full({ name: 'Tank low', op: '<', value: 10, forSec: 0, action: { kind: 'alert', roles: ['Operator'], message: 'Fill the tank' } }), confirm: confirmBy(admin) });
    expect(r.status).toBe(201);
    move(1000); await reading(5);
    const open = (await admin.client.req('GET', '/api/alerts')).json.alerts.filter((a: { kind: string }) => a.kind === 'rule');
    expect(open[0].message).toContain('Fill the tank');
    move(1000); await reading(50);
    expect((await h.stores.rules.get(r.json.rule.id))!.activeAlertId).toBeUndefined();
  });
});

describe('Auto with times for a period', () => {
  const fixed = (d: Date) => ({ kind: 'fixed' as const, time: ist(d) });
  const day = (n: number) => istDate(new Date(h.clock.now.getTime() + n * 86_400_000));
  const mine = (over: object) => ({ name: 'Own times', target: { kind: 'device', deviceId: 'd_l1' }, days: [0, 1, 2, 3, 4, 5, 6], exceptions: [], enabled: true, ...over });
  it('own times win during the period only, choosing Auto inside them switches ON at once, and deleting them clears the device', async () => {
    for (const s of await h.stores.schedules.list()) await h.stores.schedules.delete(s.id);
    // Noon in India, so that no time below passes midnight.
    h.clock.now = new Date(`${istDate(new Date(h.clock.now.getTime() + 86_400_000))}T06:30:00Z`);
    [admin, op] = [await signedIn(h, 'Admin', '*', { at: h.clock.now }), await signedIn(h, 'Operator', ['site_a'], { at: h.clock.now })]; // a day later the old sessions are over
    await idle('d_l1');
    const at = (min: number) => new Date(h.clock.now.getTime() + min * 60_000);
    const group = await admin.client.req('POST', '/api/schedules', { ...night({ name: 'Group', on: fixed(at(300)), off: fixed(at(360)) }), confirm: confirmBy(admin) });
    expect(group.status).toBe(201);
    expect((await admin.client.req('POST', '/api/schedules', { ...mine({ on: fixed(at(-60)), off: fixed(at(60)), from: day(2), until: day(1) }), confirm: confirmBy(admin) })).status).toBe(400);
    await online('d_l1');
    const own = await admin.client.req('POST', '/api/schedules', { ...mine({ on: fixed(at(-60)), off: fixed(at(60)), from: day(0), until: day(1) }), confirm: confirmBy(admin) });
    expect(own.status, own.text).toBe(201);
    await waitFor(async () => to('light-1', 'schedule').at(-1)?.body.on === ist(at(-60)));
    const shown = async (as = admin) => (await as.client.req('GET', '/api/devices/d_l1')).json.device.scheduleText as string;
    expect(await shown()).toMatch(/ON 11:00 AM, OFF 1:00 PM, .* to /);

    // Saving alone switches nothing; a person choosing Auto inside the ON time does, once.
    await idle('d_l1');
    expect(await runSchedules(deps)).toBe(0);
    expect((await op.client.req('POST', '/api/devices/d_l1/commands', { action: 'auto', password: op.user.password, reason: 'Back to its times' })).status).toBe(201);
    await idle('d_l1');
    move(5_000); await online('d_l1');
    expect(await runSchedules(deps)).toBe(1);
    expect((await waitFor(async () => to('light-1', 'on')[0])).body.keepMode).toBe(true);
    await idle('d_l1');
    expect(await runSchedules(deps)).toBe(0);

    // After the period the group's schedule applies again.
    const start = h.clock.now;
    h.clock.now = new Date(start.getTime() + 2 * 86_400_000);
    expect(await shown(await signedIn(h, 'Admin', '*', { at: h.clock.now }))).toMatch(/ON 5:00 PM, OFF 6:00 PM$/);
    h.clock.now = start; await online('d_l1');

    got = [];
    expect((await admin.client.req('POST', `/api/schedules/${group.json.id}/delete`, { confirm: confirmBy(admin) })).status).toBe(200);
    expect((await admin.client.req('POST', `/api/schedules/${own.json.id}/delete`, { confirm: confirmBy(admin) })).status).toBe(200);
    const cleared = await waitFor(async () => to('light-1', 'schedule').at(-1));
    expect(cleared.body.on).toBeUndefined(); expect(cleared.body.off).toBeUndefined();
    await idle('d_l1');
  });
});
