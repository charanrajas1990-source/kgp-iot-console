/** Pretend devices that speak exactly as the client's own device software does, over a real broker. */
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pushInterval, type AutomationDeps } from '../src/domain/automation.ts';
import { systemDispatch } from '../src/domain/commands.ts';
import { ClientDevices } from '../src/mqtt/client-devices.ts';
import type { Device } from '../src/store/devices.ts';
import { signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
let bus: MqttClient;
let op: Awaited<ReturnType<typeof signedIn>>;
const at = new Date().toISOString();
const base = { expectedIntervalSec: 15, simulated: true, createdAt: at, siteId: 'site_a', network: 'LTE' as const, commandMode: 'json' as const, capabilities: { reboot: true, ota: true } };
const devices: Device[] = [
  { ...base, id: 'd_light', slug: 'test-light', name: 'TEST-LIGHT', typeKey: 'street_light' },
  { ...base, id: 'd_water', slug: 'wq-test', name: 'WQ-TEST', typeKey: 'water_quality' },
  { ...base, id: 'd_tank', slug: 'tank-test', name: 'TANK-TEST', typeKey: 'tank' },
  { ...base, id: 'd_park', slug: 'park-test', name: 'PARK-TEST', typeKey: 'parking' },
  { ...base, id: 'd_bin', slug: 'bin-test', name: 'BIN-TEST', typeKey: 'dustbin' },
];
const light = { relay: false, deaf: false, control: [] as Record<string, unknown>[] };
const PRIVATE = '404000000000001';
const reading = () => JSON.stringify({
  device: 'Test-Light', simCard: { iccid: PRIVATE, imsi: PRIVATE, imei: PRIVATE, operator: 'Airtel' }, time: '18:30:05', temperature: 41.5, voltage: 231.2, current: 0.4,
  power: 88, energy: 12.4, frequency: 50, pf: 0.96, latitude: 16.5, longitude: 81.5, relay: light.relay, door: false, signal: 20, network: true, gprs: true, mqtt: true, n: Math.random(),
});
const report = async () => { h.clock.now = new Date(); await bus.publishAsync('streetlight/Test-Light/status', reading()); };
const values = async (id: string) => (await h.stores.devices.get(id))!.state.values;
const send = (id: string, action: string) => op.client.req('POST', `/api/devices/${id}/commands`, { password: op.user.password, reason: 'Test from the field', action });
const statusOf = async (id: string) => (await h.stores.commands.get(id))!.status;

beforeAll(async () => {
  h = await startHarness();
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: at });
  for (const d of devices) await h.stores.devices.create(d);
  op = await signedIn(h, 'Operator', ['site_a']);
  bus = await mqtt.connectAsync(h.mqttUrl, { clientId: 'Test-Light' });
  bus.on('message', (_t, buf) => {
    const m = JSON.parse(buf.toString()) as Record<string, unknown>;
    light.control.push(m);
    if (light.deaf) return;
    if (m.action === 'restart') void bus.publishAsync('streetlight/Test-Light/alert', '{"restart":"initiated"}');
    if (m.action === 'manual_on') light.relay = true;
    if (m.action === 'manual_off') light.relay = false;
    void report();
  });
  await bus.subscribeAsync('streetlight/Test-Light/control', { qos: 1 });
  await report();
  await waitFor(async () => (await values('d_light')).load === 88);
}, 60_000);
afterAll(async () => { await bus?.endAsync(); await h?.stop(); });

describe('the client’s street light', () => {
  it('shows its readings, operator and signal, and keeps the SIM’s private numbers nowhere', async () => {
    const d = (await h.stores.devices.get('d_light'))!;
    expect(d.state.values).toMatchObject({ voltage: 231.2, current: 0.4, load: 88, energy: 12.4, pf: 0.96, temp: 41.5, freq: 50, door: 'Closed' });
    expect(d.state.info).toMatchObject({ simOperator: 'Airtel', signal: -73 });
    const out = new ClientDevices().read('streetlight/Test-Light/status', reading());
    expect(JSON.stringify(out)).not.toContain(PRIVATE);
    expect(JSON.stringify(new ClientDevices().read('streetlight/x/status', `{"imsi":"${PRIVATE}"`))).not.toContain(PRIVATE);
  });

  it('is shown where its own GPS says it is, not at its site', async () => {
    const page = async () => (await op.client.req('GET', '/api/devices/d_light')).json.device;
    expect(await page()).toMatchObject({ lat: 16.5, lng: 81.5, place: 'gps', gpsAt: expect.any(String) });
    // no position found yet: the last one stays
    await bus.publishAsync('streetlight/Test-Light/status', reading().replace('16.5', '0').replace('81.5', '0').replace('41.5', '42.5'));
    await waitFor(async () => (await values('d_light')).temp === 42.5);
    expect(await page()).toMatchObject({ lat: 16.5, lng: 81.5, place: 'gps' });
    // one without GPS has only its site, and that is said
    const site = (await h.stores.sites.list()).find((s) => s.id === 'site_a')!;
    await h.stores.sites.update(site, { ...site, lat: 16.54, lng: 81.52 });
    expect((await op.client.req('GET', '/api/devices/d_tank')).json.device).toMatchObject({ lat: 16.54, place: 'site' });
  });

  it('is Confirmed only when its next reading shows that the lamp switched', async () => {
    const r = await send('d_light', 'on');
    expect(r.json.command.status).toBe('waiting');
    await waitFor(async () => (await statusOf(r.json.command.id)) === 'confirmed');
    expect(light.control.at(-1)).toEqual({ action: 'manual_on' });
    light.deaf = true;
    const off = await send('d_light', 'off');
    await report(); await report();
    await new Promise((ok) => setTimeout(ok, 300));
    expect(await statusOf(off.json.command.id)).toBe('waiting');
    light.deaf = false; light.relay = false;
    await report();
    await waitFor(async () => (await statusOf(off.json.command.id)) === 'confirmed');
  });

  it('restarts, and says honestly that Auto and times cannot be confirmed', async () => {
    const r = await send('d_light', 'reboot');
    await waitFor(async () => (await statusOf(r.json.command.id)) === 'confirmed');
    expect((await send('d_light', 'auto')).json.command.status).toBe('sent_unconfirmed');
    const s = await systemDispatch(h.commandDeps, { id: 's', name: 'Schedule' }, 'd_light', 'schedule', 'Times', { on: '18:24', off: '05:47' });
    expect(s.status).toBe('sent_unconfirmed');
    await waitFor(async () => light.control.at(-1)?.on_hour === 18);
    expect(light.control.at(-1)).toEqual({ on_hour: 18, on_min: 24, off_hour: 5, off_min: 47 });
  });

  it('stays in auto when a schedule finds the lamp already right, and returns to auto with the next times', async () => {
    const sys = (a: 'on' | 'off' | 'schedule', p?: Record<string, unknown>) => systemDispatch(h.commandDeps, { id: 's', name: 'Schedule' }, 'd_light', a, 'Schedule', p);
    light.control = [];
    const same = await sys('off');
    await report();
    await waitFor(async () => (await statusOf(same.id)) === 'confirmed');
    expect(light.control).toEqual([]);
    const on = await sys('on');
    await waitFor(async () => (await statusOf(on.id)) === 'confirmed');
    expect(light.control).toEqual([{ action: 'manual_on' }]);
    await sys('schedule', { on: '18:24', off: '05:47' });
    await waitFor(async () => light.control.length === 2);
    expect(light.control[1]).toMatchObject({ action: 'auto', on_hour: 18 });
  });

  it('is never asked for a reporting speed or an update it cannot do', async () => {
    const d = (await h.stores.devices.get('d_light'))!;
    expect(await pushInterval({ ...h.commandDeps, ...h.alertDeps } as AutomationDeps, { id: 'x', name: 'x' }, d, 'x')).toBe(false);
    await expect(h.commandDeps.publisher.publish('devices/test-light/command', JSON.stringify({ action: 'ota', url: 'https://x' }))).rejects.toThrow(/could never be confirmed/);
  });
});

describe('the client’s small sensors', () => {
  const cases: [string, string, Record<string, unknown>, Record<string, unknown>][] = [
    ['WQ-TEST', 'd_water', { pH: 7.2, tds: 310, turbidity: 0.4, temperature: 27, dissolvedOxygen: 8, conductivity: 465, status: 'safe' }, { ph: 7.2, tds: 310, turbidity: 0.4, temp: 27, status: 'safe' }],
    ['TANK-TEST', 'd_tank', { waterLevel: 75, waterVolume: 750, capacity: 1000, motorStatus: 'on', motorMode: 'auto', sensors: { level_0: true } }, { level: 75, volume: 750, capacity: 1000, pump: 'ON' }],
    ['PARK-TEST', 'd_park', { totalSlots: 8, occupiedSlots: 2, freeSlots: 6, occupancyRate: 25, slots: [], avgParkingDuration: '2.5 hours', peakHours: 'x' }, { total: 8, occupied: 2, available: 6, occupancy: 25 }],
    ['BIN-TEST', 'd_bin', { fillLevel: 42, capacity: 120, temperature: 30, odorLevel: 'low', humidity: 55, gasLevel: 100 }, { fill: 42, capacity: 120, temp: 30, odorLevel: 'low', gasLevel: 100 }],
  ];
  it.each(cases)('%s: shows what it measures and nothing its software makes up', async (id, dev, body, want) => {
    await bus.publishAsync(`device/${id}/telemetry`, JSON.stringify({ deviceId: id, name: 'x', location: 'y', ...body, isOnline: true, lastUpdate: 5 }));
    await waitFor(async () => Object.keys(await values(dev)).length > 0);
    expect(await values(dev)).toEqual(want);
  });

  it('says why it cannot be restarted from the console', async () => {
    h.clock.now = new Date();
    const r = await op.client.req('GET', '/api/devices/d_tank/control');
    const all = JSON.stringify(r.json);
    expect(all).toContain('takes no commands');
    expect((await send('d_tank', 'reboot')).status).toBe(409);
  });

  it('keeps a warning that repeats with every reading only once', () => {
    let now = 0;
    const c = new ClientDevices(() => now);
    const warn = () => c.read('device/BIN-TEST/status', '{"alertType":"bin_full"}').length;
    expect([warn(), warn()]).toEqual([1, 0]);
    now = 2 * 3600_000;
    expect(warn()).toBe(1);
  });

  it('ignores ids and topics that are not allowed, and leaves standard devices alone', () => {
    const c = new ClientDevices();
    expect(c.read('device/<b>/telemetry', '{}')).toEqual([]);
    expect(c.read('other/x/status', '{}')).toEqual([]);
    expect(c.write('devices/borewell-motor-01/command', '{"action":"on"}')).toBeNull();
  });
});
