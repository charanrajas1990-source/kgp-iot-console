import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { ingestTelemetry } from '../src/domain/ingest.ts';
import { runRollup } from '../src/domain/rollup.ts';
import { Client, createUser, seedBasic, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
let admin: Client;

beforeAll(async () => {
  h = await startHarness();
  await seedBasic(h.stores);
  const u = await createUser(h.stores, 'Admin', '*');
  admin = new Client(h.apiUrl);
  expect((await admin.login(u.email, u.password)).status).toBe(200);
});
afterAll(async () => h?.stop());

const publish = (topic: string, body: unknown) =>
  h.publisher.publishAsync(topic, typeof body === 'string' ? body : JSON.stringify(body));

const fleetDevice = async (id: string) => {
  const r = await admin.req('GET', '/api/fleet?pageSize=200');
  return (r.json.devices as any[]).find((d) => d.id === id);
};

describe('message → storage → screen', () => {
  it('a never-heard device shows as "never", then online with values after its first message', async () => {
    expect((await fleetDevice('dev_motor')).connectivity).toBe('never');
    await publish('devices/borewell-motor-01/telemetry', { device: 'BOREWELL-MOTOR-01', values: { rpm: 1440, vibration: 1.2 } });
    const d = await waitFor(async () => { const x = await fleetDevice('dev_motor'); return x?.connectivity === 'online' && x; });
    expect(d.values).toMatchObject({ rpm: 1440, vibration: 1.2 });
    expect(d.lastSeenAt).toBeTruthy();
  });

  it('keeps every reading in history (not lost on refresh)', async () => {
    const rows = await h.stores.telemetry.range('dev_motor', '2000-01-01T00:00:00Z', '2100-01-01T00:00:00Z');
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const now = new Date();
    const r = await admin.req('GET', `/api/devices/dev_motor/readings?metric=rpm&from=${new Date(now.getTime() - 3600_000).toISOString()}&to=${new Date(now.getTime() + 60_000).toISOString()}`);
    expect(r.status).toBe(200);
    expect(r.json.resolution).toBe('raw');
    expect(r.json.points.at(-1).v).toBe(1440);
  });

  it('pushes the reading to a signed-in browser over the WebSocket', async () => {
    const { json } = await admin.req('POST', '/api/ws-ticket');
    const ws = new WebSocket(`${h.apiUrl.replace('http', 'ws')}/api/ws?ticket=${json.ticket}`);
    const events: any[] = [];
    ws.on('message', (m) => events.push(JSON.parse(m.toString())));
    await waitFor(async () => events.some((e) => e.type === 'hello'));
    await publish('devices/borewell-motor-01/telemetry', { values: { rpm: 1452 } });
    const ev = await waitFor(async () => events.find((e) => e.type === 'readings'));
    expect(ev.items[0]).toMatchObject({ deviceId: 'dev_motor', values: { rpm: 1452 } });
    ws.close();
  });

  it('marks a device offline once it is silent for 3 × its interval', async () => {
    const real = h.clock.now;
    h.clock.now = new Date(Date.now() + 46_000);
    expect((await fleetDevice('dev_motor')).connectivity).toBe('offline');
    h.clock.now = real;
  });

  it('flags readings outside the reference limit and lists problems first', async () => {
    await publish('devices/ohss-overhead-tank/telemetry', { values: { level: 12, pump: 'Idle' } });
    await waitFor(async () => (await fleetDevice('dev_tank'))?.values.level === 12);
    const r = await admin.req('GET', '/api/fleet');
    expect(r.json.devices[0].id).toBe('dev_tank');
    expect(r.json.devices[0].outOfRange).toEqual([{ metric: 'level', direction: 'low' }]);
    expect(r.json.counts.attention).toBe(1);
  });
});

describe('ingest rules', () => {
  const deps = () => ({ stores: h.stores, live: h.hub, clock: () => new Date(), health: h.health });

  it('identifies the device by topic, not by the name in the body', async () => {
    const r = await ingestTelemetry(deps(), { topic: 'devices/ohss-overhead-tank/telemetry', payload: JSON.stringify({ device: 'BOREWELL-MOTOR-01', values: { level: 55 } }) });
    expect(r).toMatchObject({ result: 'accepted', deviceId: 'dev_tank' });
  });

  it('sends unregistered topics to Discovered devices', async () => {
    const r = await ingestTelemetry(deps(), { topic: 'devices/new-thing-7/telemetry', payload: '{"values":{"x":1}}' });
    expect(r).toEqual({ result: 'discovered', slug: 'new-thing-7' });
    const list = await h.stores.discovered.list();
    expect(list.find((d) => d.slug === 'new-thing-7')).toMatchObject({ status: 'new', messageCount: 1 });
  });

  it('logs rejected messages and unknown fields instead of dropping them', async () => {
    const bad = await ingestTelemetry(deps(), { topic: 'devices/ohss-overhead-tank/telemetry', payload: 'garbage' });
    expect(bad).toEqual({ result: 'rejected', reason: 'Message is not valid JSON' });
    const partial = await ingestTelemetry(deps(), { topic: 'devices/ohss-overhead-tank/telemetry', payload: JSON.stringify({ values: { level: 50, colour: 'red', temp: 'hot' } }) });
    expect(partial.result).toBe('partial');
    const day = new Date().toISOString().slice(0, 10);
    const rejected = await h.stores.ephemeral.rejectedOn(day);
    expect(rejected.some((e) => e.reason === 'Message is not valid JSON')).toBe(true);
    const p = rejected.find((e) => e.result === 'partial')!;
    expect(p.unknownFields).toEqual(['colour']);
    expect(p.rejectedFields?.[0]?.key).toBe('temp');
  });

  it('stores a duplicate delivery once', async () => {
    const ts = Math.floor(Date.now() / 1000) - 5;
    const body = JSON.stringify({ values: { fill: 40 }, ts });
    const a = await ingestTelemetry(deps(), { topic: 'devices/market-smart-dustbin-04/telemetry', payload: body });
    const b = await ingestTelemetry(deps(), { topic: 'devices/market-smart-dustbin-04/telemetry', payload: body });
    expect(a.result).toBe('accepted');
    expect(b.result).toBe('duplicate');
  });

  it('keeps an out-of-order reading in history without overwriting the newer one', async () => {
    const t = Math.floor(Date.now() / 1000);
    await ingestTelemetry(deps(), { topic: 'devices/market-smart-dustbin-04/telemetry', payload: JSON.stringify({ values: { fill: 70 }, ts: t }) });
    const old = await ingestTelemetry(deps(), { topic: 'devices/market-smart-dustbin-04/telemetry', payload: JSON.stringify({ values: { fill: 10 }, ts: t - 120 }) });
    expect(old.result).toBe('older');
    const state = await h.stores.devices.get('dev_bin');
    expect(state!.state.values.fill).toBe(70);
    const rows = await h.stores.telemetry.range('dev_bin', '2000-01-01T00:00:00Z', '2100-01-01T00:00:00Z');
    expect(rows.map((r) => r.values.fill)).toContain(10);
  });

  it('builds hourly and daily summaries for 7- and 30-day charts', async () => {
    await runRollup(h.stores, new Date());
    const now = new Date();
    const r = await admin.req('GET', `/api/devices/dev_bin/readings?metric=fill&from=${new Date(now.getTime() - 7 * 86400_000).toISOString()}&to=${now.toISOString()}`);
    expect(r.json.resolution).toBe('hour');
    expect(r.json.points.length).toBeGreaterThanOrEqual(1);
    // The two readings are 2 minutes apart, so just after the hour they fall in two hourly points.
    const last = r.json.points.slice(-2) as { min: number; max: number }[];
    expect(Math.min(...last.map((p) => p.min))).toBeLessThanOrEqual(10);
    expect(Math.max(...last.map((p) => p.max))).toBeGreaterThanOrEqual(70);
  });
});
