import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sweepCommands } from '../src/domain/commands.ts';
import type { Device } from '../src/store/devices.ts';
import { signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
const at = new Date().toISOString();
const base = { expectedIntervalSec: 15, simulated: true, createdAt: at, siteId: 'site_a', network: 'LTE' as const };
const devices: Device[] = [
  { ...base, id: 'd_json', slug: 'json-motor', name: 'JSON-MOTOR', typeKey: 'motor', commandMode: 'json', capabilities: { reboot: true, ota: false } },
  { ...base, id: 'd_legacy', slug: 'legacy-light', name: 'LEGACY-LIGHT', typeKey: 'street_light', commandMode: 'legacy', capabilities: { reboot: false, ota: false } },
  { ...base, id: 'd_valve', slug: 'json-valve', name: 'JSON-VALVE', typeKey: 'irrigation_valve', commandMode: 'json', capabilities: { reboot: true, ota: false } },
  { ...base, id: 'd_gps', slug: 'van-gps', name: 'VAN-GPS', typeKey: 'gps_tracker', commandMode: 'json', capabilities: { reboot: false, ota: false } },
  { ...base, id: 'd_off', slug: 'offline-motor', name: 'OFFLINE-MOTOR', typeKey: 'motor', commandMode: 'json', capabilities: { reboot: true, ota: false } },
  { ...base, id: 'd_other', slug: 'other-site-valve', name: 'OTHER-SITE-VALVE', typeKey: 'irrigation_valve', commandMode: 'json', capabilities: { reboot: true, ota: false }, siteId: 'site_b' },
];

/** A fake device: records commands and replies the way it is told to. */
class FakeDevice {
  received: { topic: string; body: string; retain: boolean }[] = [];
  reply: 'ok' | 'silent' | 'expired' = 'ok';
  constructor(private client: MqttClient) {
    client.on('message', (topic, buf, packet) => {
      const body = buf.toString();
      this.received.push({ topic, body, retain: packet.retain });
      if (!topic.endsWith('/command') || topic.endsWith('/telemetry/command') || this.reply === 'silent') return;
      const cmd = JSON.parse(body) as { commandId: string };
      const slug = topic.split('/')[1];
      void client.publishAsync(`devices/${slug}/status`, JSON.stringify({ commandId: cmd.commandId, result: this.reply }));
    });
  }
  static async start(url: string) {
    const c = await mqtt.connectAsync(url, { clientId: `fake-${Math.random().toString(36).slice(2, 8)}` });
    await c.subscribeAsync(['devices/+/command', 'devices/+/telemetry/command']);
    return new FakeDevice(c);
  }
  end() { return this.client.endAsync(); }
}

let fake: FakeDevice;
let op: Awaited<ReturnType<typeof signedIn>>;

/** Makes a device look like it reported just now. */
async function report(id: string, values: Record<string, number | string> = { rpm: 1440 }) {
  const now = new Date();
  h.clock.now = now;
  await h.stores.devices.applyReading(id, now.toISOString(), now.toISOString(), values);
}

const send = (c: typeof op, id: string, body: Record<string, unknown>) =>
  c.client.req('POST', `/api/devices/${id}/commands`, { password: c.user.password, reason: 'Test from the field', ...body });

beforeAll(async () => {
  h = await startHarness();
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: at });
  await h.stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: at });
  for (const d of devices) await h.stores.devices.create(d);
  fake = await FakeDevice.start(h.mqttUrl);
  op = await signedIn(h, 'Operator', ['site_a']);
});
afterAll(async () => { await fake?.end(); await h?.stop(); });
afterEach(() => { fake.reply = 'ok'; });

describe('JSON commands with replies', () => {
  it('shows Waiting, then Confirmed only after the device replies', async () => {
    await report('d_json');
    const r = await send(op, 'd_json', { action: 'on', acceptWarning: true });
    expect(r.status).toBe(201);
    expect(r.json.command.status).toBe('waiting');
    expect(r.json.command.actionLabel).toBe('Force Run');
    const msg = await waitFor(async () => fake.received.find((m) => m.topic === 'devices/json-motor/command'));
    const payload = JSON.parse(msg.body);
    expect(payload).toMatchObject({ commandId: r.json.command.id, action: 'on' });
    expect(Date.parse(payload.expiresAt) - Date.parse(r.json.command.createdAt)).toBe(30_000);
    expect(msg.retain).toBe(false);
    const done = await waitFor(async () => {
      const c = await op.client.req('GET', `/api/commands/${r.json.command.id}`);
      return c.json.command.status === 'confirmed' && c.json.command;
    });
    expect(done.repliedAt).toBeTruthy();
    // The result is written just after the status changes.
    const entries = await waitFor(async () => {
      const list = (await h.stores.audit.month(at.slice(0, 7))).entries;
      return list.some((e) => e.action === 'Command result' && e.deviceId === 'd_json' && e.result === 'ok') && list;
    });
    expect(entries.some((e) => e.action === 'Command' && e.deviceId === 'd_json' && e.reason === 'Test from the field')).toBe(true);
  });

  it('shows No reply after the timeout, and records a late reply honestly', async () => {
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'silent';
    const r = await send(op, 'd_valve', { action: 'off' });
    expect(r.json.command.status).toBe('waiting');
    // Before the deadline the sweeper leaves it alone.
    expect(await sweepCommands(h.commandDeps)).toBe(0);
    h.clock.now = new Date(Date.now() + 31_000);
    expect(await sweepCommands(h.commandDeps)).toBe(1);
    const c = await op.client.req('GET', `/api/commands/${r.json.command.id}`);
    expect(c.json.command.status).toBe('no_reply');
    // The lock is released: a new command can go.
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'ok';
    // The device finally answers the old command.
    await h.publisher.publishAsync('devices/json-valve/status', JSON.stringify({ commandId: r.json.command.id, result: 'ok' }));
    await waitFor(async () => (await op.client.req('GET', `/api/commands/${r.json.command.id}`)).json.command.status === 'replied_late');
  });

  it('a reply saying the command expired is Failed, not Confirmed', async () => {
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'expired';
    const r = await send(op, 'd_valve', { action: 'on' });
    const c = await waitFor(async () => {
      const x = (await op.client.req('GET', `/api/commands/${r.json.command.id}`)).json.command;
      return x.status !== 'waiting' && x;
    });
    expect(c.status).toBe('failed');
    expect(c.detail).toMatch(/too late/);
  });

  it('ignores a reply from a different device', async () => {
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'silent';
    const r = await send(op, 'd_valve', { action: 'on' });
    await h.publisher.publishAsync('devices/json-motor/status', JSON.stringify({ commandId: r.json.command.id, result: 'ok' }));
    await new Promise((res) => setTimeout(res, 300));
    expect((await op.client.req('GET', `/api/commands/${r.json.command.id}`)).json.command.status).toBe('waiting');
    h.clock.now = new Date(Date.now() + 31_000);
    await sweepCommands(h.commandDeps);
  });

  it('blocks a second command while one is waiting', async () => {
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'silent';
    const first = await send(op, 'd_valve', { action: 'on' });
    expect(first.status).toBe(201);
    const second = await send(op, 'd_valve', { action: 'off' });
    expect(second.status).toBe(409);
    expect(second.json.message).toMatch(/still waiting/);
    const info = await op.client.req('GET', '/api/devices/d_valve/control');
    expect(info.json.pending.id).toBe(first.json.command.id);
    expect(info.json.actions.every((a: { allowed: boolean }) => !a.allowed)).toBe(true);
    h.clock.now = new Date(Date.now() + 31_000);
    await sweepCommands(h.commandDeps);
  });

  it('two people pressing at the same moment: exactly one command goes', async () => {
    await report('d_valve', { flowRate: 10 });
    fake.reply = 'silent';
    const other = await signedIn(h, 'Admin', '*');
    const results = await Promise.all([send(op, 'd_valve', { action: 'on' }), send(other, 'd_valve', { action: 'off' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    h.clock.now = new Date(Date.now() + 31_000);
    await sweepCommands(h.commandDeps);
  });
});

describe('legacy plain ON/OFF', () => {
  it('sends ON and says "Sent, not confirmed"', async () => {
    await report('d_legacy', { load: 0 });
    const r = await send(op, 'd_legacy', { action: 'on' });
    expect(r.status).toBe(201);
    expect(r.json.command.status).toBe('sent_unconfirmed');
    const msg = await waitFor(async () => fake.received.find((m) => m.topic === 'devices/legacy-light/telemetry/command'));
    expect(msg.body).toBe('ON');
    expect(msg.retain).toBe(false);
  });

  it('does not offer Auto', async () => {
    await report('d_legacy', { load: 0 });
    const info = await op.client.req('GET', '/api/devices/d_legacy/control');
    const auto = info.json.actions.find((a: { action: string }) => a.action === 'auto');
    expect(auto.allowed).toBe(false);
    expect(auto.why).toMatch(/only understands ON and OFF/);
    await new Promise((res) => setTimeout(res, 3100)); // past the double-press lock
    const r = await send(op, 'd_legacy', { action: 'auto' });
    expect(r.status).toBe(409);
  });
});

describe('safety rules', () => {
  it('never sends to an offline device, and publishes nothing', async () => {
    h.clock.now = new Date();
    await h.stores.devices.applyReading('d_off', new Date(Date.now() - 3600_000).toISOString(), new Date(Date.now() - 3600_000).toISOString(), { rpm: 0 });
    const before = fake.received.length;
    const r = await send(op, 'd_off', { action: 'off', acceptWarning: true });
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/offline/);
    await new Promise((res) => setTimeout(res, 200));
    expect(fake.received.slice(before).some((m) => m.topic.includes('offline-motor'))).toBe(false);
  });

  it('asks for the stronger warning on a motor', async () => {
    await report('d_json');
    const r = await send(op, 'd_json', { action: 'off' });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/warning/);
  });

  it('immobilizes a vehicle only when a fresh reading shows it stopped', async () => {
    await report('d_gps', { speed: 42 });
    let r = await send(op, 'd_gps', { action: 'off' });
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/stopped/);
    await report('d_gps', { speed: 0 });
    h.clock.now = new Date(Date.now() + 35_000); // still online (under 45 s) but older than 2 reports
    r = await send(op, 'd_gps', { action: 'off' });
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/fresh reading/);
    await report('d_gps', { speed: 0 });
    r = await send(op, 'd_gps', { action: 'off' });
    expect(r.status).toBe(201);
    expect(r.json.command.actionLabel).toBe('Engine Immobilized');
  });

  it('a no-reply command for a stopped device is never re-sent', async () => {
    const topics = fake.received.filter((m) => m.topic === 'devices/van-gps/command').length;
    h.clock.now = new Date(Date.now() + 31_000);
    await sweepCommands(h.commandDeps);
    await new Promise((res) => setTimeout(res, 200));
    expect(fake.received.filter((m) => m.topic === 'devices/van-gps/command').length).toBe(topics);
  });
});

describe('who may send', () => {
  it('checks the password and records a wrong one', async () => {
    await report('d_valve', { flowRate: 10 });
    const r = await op.client.req('POST', '/api/devices/d_valve/commands', { action: 'on', password: 'wrong', reason: 'Testing' });
    expect(r.status).toBe(403);
    expect(r.json.message).toMatch(/password is not correct/);
    const { entries } = await h.stores.audit.month(at.slice(0, 7));
    expect(entries.some((e) => e.action === 'Command' && e.result === 'denied' && e.detail === 'Wrong password')).toBe(true);
  });

  it('locks out after 5 wrong passwords', async () => {
    const u = await signedIn(h, 'Operator', '*');
    await report('d_valve', { flowRate: 10 });
    for (let i = 0; i < 5; i++) await u.client.req('POST', '/api/devices/d_valve/commands', { action: 'on', password: 'nope', reason: 'Testing' });
    const r = await send(u, 'd_valve', { action: 'on' });
    expect(r.status).toBe(429);
  });

  it('needs a reason', async () => {
    await report('d_valve', { flowRate: 10 });
    const r = await send(op, 'd_valve', { action: 'on', reason: ' ' });
    expect(r.status).toBe(400);
  });

  it('refuses a Viewer, and hides other sites', async () => {
    const viewer = await signedIn(h, 'Viewer', '*');
    await report('d_valve', { flowRate: 10 });
    expect((await send(viewer, 'd_valve', { action: 'on' })).status).toBe(403);
    const info = await viewer.client.req('GET', '/api/devices/d_valve/control');
    expect(info.json.mayControl).toBe(false);
    await report('d_other', { flowRate: 10 });
    expect((await send(op, 'd_other', { action: 'on' })).status).toBe(404);
    expect((await op.client.req('GET', '/api/devices/d_other/control')).status).toBe(404);
  });
});

describe('reboot', () => {
  it('reboots one device with a reply', async () => {
    await report('d_json');
    const r = await send(op, 'd_json', { action: 'reboot' });
    expect(r.status).toBe(201);
    await waitFor(async () => (await op.client.req('GET', `/api/commands/${r.json.command.id}`)).json.command.status === 'confirmed');
  });

  it('refuses reboot on legacy firmware', async () => {
    await report('d_legacy', { load: 0 });
    await new Promise((res) => setTimeout(res, 3100));
    const r = await send(op, 'd_legacy', { action: 'reboot' });
    expect(r.status).toBe(409);
  });

  it('reboot many needs the exact number typed, then sends one command per device', async () => {
    // Bulk commands are for Admins and Vendors (scope 6.1); this Admin is limited to site_a.
    const op = await signedIn(h, 'Admin', ['site_a']);
    await report('d_json');
    await report('d_valve', { flowRate: 10 });
    const cand = await op.client.req('GET', '/api/commands/reboot-candidates');
    expect(cand.json.count).toBe(2); // site_a only: motor and valve (GPS has no reboot, legacy cannot)
    let r = await op.client.req('POST', '/api/commands/reboot', { confirmCount: 5, password: op.user.password, reason: 'Firmware hang' });
    expect(r.status).toBe(400);
    expect(r.json.message).toMatch(/Type 2/);
    r = await op.client.req('POST', '/api/commands/reboot', { confirmCount: 2, password: op.user.password, reason: 'Firmware hang' });
    expect(r.status).toBe(202);
    expect(r.json).toEqual({ requested: 2, batches: 1 });
    await waitFor(async () => {
      const json = (await h.stores.commands.forDevice('d_json', 5)).find((c) => c.action === 'reboot' && c.batchId);
      const valve = (await h.stores.commands.forDevice('d_valve', 5)).find((c) => c.action === 'reboot' && c.batchId);
      return json && valve;
    });
  });
});
