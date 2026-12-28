/** The broker for real devices: each device alone in its own corner, over an encrypted connection. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import mqtt, { type MqttClient } from 'mqtt';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mayUse, secretHash, startBroker, type Broker } from '../src/broker/broker.ts';
import { SERVER_USER } from '../src/mqtt/topic.ts';
import { deviceSecrets } from '../src/store/device-secrets.ts';
import { seedBasic, signedIn, startHarness, waitFor, type Harness } from './harness.ts';

const SERVER_PASSWORD = 's'.repeat(40);
let dir: string; let cert: string; let broker: Broker; let h: Harness; let server: MqttClient;
let motor: { userName: string; password: string };
const heard: { topic: string; body: string; retain: boolean }[] = [];
const opts = (username: string, password: string, extra: Record<string, unknown> = {}) => ({ clientId: username, username, password, reconnectPeriod: 0, connectTimeout: 4000, ca: cert, servername: 'mqtt.example.test', ...extra });
const device = (username: string, password: string, extra = {}) => mqtt.connectAsync(`mqtts://127.0.0.1:${broker.tlsPort}`, opts(username, password, extra), false);
const pause = (ms = 200) => new Promise((ok) => setTimeout(ok, ms));

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kgp-broker-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=mqtt.example.test', '-addext', 'subjectAltName=DNS:mqtt.example.test', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  cert = readFileSync(join(dir, 'c'), 'utf8');
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  broker = await startBroker({ lookup: (s) => deviceSecrets(h.stores.db).hashOf(s), serverPassword: SERVER_PASSWORD, plainPort: 0, openPort: 0, tlsPort: 0, tls: { cert, key: readFileSync(join(dir, 'k'), 'utf8') } });
  server = await mqtt.connectAsync(`mqtt://127.0.0.1:${broker.plainPort}`, { username: SERVER_USER, password: SERVER_PASSWORD });
  server.on('message', (topic, buf, p) => heard.push({ topic, body: buf.toString(), retain: p.retain }));
  await server.subscribeAsync(['devices/+/telemetry', 'devices/+/status']);
  // The console tells the broker through this server in real life; here the harness has a broker of its own.
  const real = h.commandDeps.publisher;
  const send = real.publish.bind(real);
  real.publish = async (topic, payload) => (topic.startsWith('kgp-console/') ? void (await server.publishAsync(topic, payload)) : send(topic, payload));
}, 60_000);
afterAll(async () => { await server?.endAsync(true); await broker?.close(); await h?.stop(); rmSync(dir, { recursive: true, force: true }); });

const make = async (id: string) => {
  const a = await signedIn(h, 'Admin', '*');
  return a.client.req('POST', `/api/manage/devices/${id}/connection`, { password: a.user.password, reason: 'New board fitted' });
};

describe('signing in', () => {
  it('an Admin makes the password; it is shown once and only its hash is kept', async () => {
    const op = await signedIn(h, 'Operator', '*');
    expect((await op.client.req('POST', '/api/manage/devices/dev_motor/connection', { password: op.user.password, reason: 'x y z' })).status).toBe(403);
    const admin = await signedIn(h, 'Admin', '*');
    expect((await admin.client.req('POST', '/api/manage/devices/dev_motor/connection', { password: 'wrong', reason: 'x y z' })).status).not.toBe(200);
    expect((await admin.client.req('GET', '/api/manage/devices/dev_motor/connection')).json).toEqual({ password: null });
    const r = await make('dev_motor');
    expect(r.status).toBe(200);
    motor = r.json;
    expect(motor.userName).toBe('borewell-motor-01');
    expect(motor.password.length).toBeGreaterThanOrEqual(32);
    const info = await admin.client.req('GET', '/api/manage/devices/dev_motor/connection');
    expect(info.json.password).toHaveProperty('madeAt');
    expect(info.text).not.toContain(secretHash(motor.password));
    expect(await deviceSecrets(h.stores.db).hashOf('borewell-motor-01')).toBe(secretHash(motor.password));
  });

  it('refuses wrong passwords, unknown devices, other names, and the console’s name from outside', async () => {
    const ok = await device(motor.userName, motor.password);
    await ok.endAsync();
    await expect(device(motor.userName, 'x'.repeat(32))).rejects.toThrow(/not authorized/i);
    await expect(device('nobody', motor.password)).rejects.toThrow(/not authorized/i);
    await expect(device('ohss-overhead-tank', motor.password)).rejects.toThrow(/not authorized/i);
    await expect(device(motor.userName, motor.password, { clientId: 'something-else' })).rejects.toThrow(/not authorized/i);
    await expect(mqtt.connectAsync(`mqtts://127.0.0.1:${broker.tlsPort}`, { ca: cert, servername: 'mqtt.example.test', reconnectPeriod: 0 }, false)).rejects.toThrow();
    await expect(device(SERVER_USER, SERVER_PASSWORD)).rejects.toThrow(/not authorized/i);
  });
});

describe('what a device may do', () => {
  it('keeps every device to its own topics, in all three formats', () => {
    expect(mayUse('wq-1', 'device/WQ-1/telemetry', 'send')).toBe(true);
    expect(mayUse('light', 'streetlight/light/control', 'hear')).toBe(true);
    for (const t of ['devices/other/telemetry', 'devices/wq-1/command', 'devices/+/telemetry', '#', 'constructor/wq-1/telemetry', 'kgp-console/sign-out/wq-1', 'devices/wq-1/telemetry/x']) expect(mayUse('wq-1', t, 'send')).toBe(false);
    for (const t of ['devices/+/command', '#', 'devices/other/command', 'devices/wq-1/telemetry', 'devices/wq-1/#']) expect(mayUse('wq-1', t, 'hear')).toBe(false);
  });

  it('delivers its readings and commands, and refuses to send or hear for another device', async () => {
    const c = await device(motor.userName, motor.password);
    const got: string[] = [];
    c.on('message', (t) => got.push(t));
    await c.subscribeAsync('devices/borewell-motor-01/command', { qos: 1 });
    await c.subscribeAsync(['devices/ohss-overhead-tank/command']).catch(() => undefined);
    await c.subscribeAsync(['#']).catch(() => undefined);
    await c.publishAsync('devices/borewell-motor-01/telemetry', '{"values":{"rpm":1}}', { retain: true });
    await waitFor(async () => heard.length === 1);
    expect(heard[0]).toMatchObject({ topic: 'devices/borewell-motor-01/telemetry', retain: false });
    await server.publishAsync('devices/borewell-motor-01/command', '{}');
    await server.publishAsync('devices/ohss-overhead-tank/command', '{}');
    await waitFor(async () => got.length > 0);
    await pause();
    expect(got).toEqual(['devices/borewell-motor-01/command']);
    c.publish('devices/ohss-overhead-tank/telemetry', '{"values":{"level":1}}');
    await pause();
    expect(heard).toHaveLength(1);
    await c.endAsync(true);
  });

  it('cannot leave a last message in another device’s name', async () => {
    const before = heard.length;
    const c = await device(motor.userName, motor.password, { will: { topic: 'devices/ohss-overhead-tank/status', payload: Buffer.from('{}'), qos: 0, retain: false } }).catch(() => undefined);
    c?.stream.destroy();
    await pause(400);
    expect(heard.slice(before).filter((m) => m.topic.includes('tank'))).toEqual([]);
  });

  it('never keeps a command for a device that is away, and keeps nothing for later', async () => {
    const stay = { clean: false, clientId: motor.userName };
    const c = await device(motor.userName, motor.password, stay);
    await c.subscribeAsync('devices/borewell-motor-01/command', { qos: 1 });
    await c.endAsync();
    await server.publishAsync('devices/borewell-motor-01/command', '{"action":"on"}', { qos: 0, retain: true });
    const late: string[] = [];
    const d = mqtt.connect(`mqtts://127.0.0.1:${broker.tlsPort}`, opts(motor.userName, motor.password, stay));
    d.on('message', (t) => late.push(t));
    await new Promise((ok) => d.once('connect', ok));
    await d.subscribeAsync('devices/borewell-motor-01/command', { qos: 1 });
    await pause(400);
    expect(late).toEqual([]);
    await d.endAsync();
  });

  it('ends a connection that sends something far too large', async () => {
    const before = heard.length;
    const c = await device(motor.userName, motor.password);
    const closed = new Promise((ok) => c.once('close', () => ok(true)));
    c.publish('devices/borewell-motor-01/telemetry', 'x'.repeat(100_000));
    expect(await Promise.race([closed, pause(3000)])).toBe(true);
    expect(heard).toHaveLength(before);
    await c.endAsync(true);
  });
});

describe('the door without encryption (port 1883)', () => {
  const plain = (username: string, password: string, extra: Record<string, unknown> = {}) => mqtt.connectAsync(`mqtt://127.0.0.1:${broker.openPort}`, { clientId: username, username, password, reconnectPeriod: 0, connectTimeout: 4000, ...extra }, false);

  it('needs the same password, and refuses the console’s own name', async () => {
    await expect(mqtt.connectAsync(`mqtt://127.0.0.1:${broker.openPort}`, { reconnectPeriod: 0, connectTimeout: 4000 }, false)).rejects.toThrow(/not authorized/i);
    await expect(plain('ohss-overhead-tank', 'x'.repeat(32))).rejects.toThrow(/not authorized/i);
    await expect(plain('ohss-overhead-tank', motor.password)).rejects.toThrow(/not authorized/i);
    await expect(plain(motor.userName, motor.password, { clientId: 'ESP32_TANK_1a2b' })).rejects.toThrow(/not authorized/i);
    await expect(plain(SERVER_USER, SERVER_PASSWORD)).rejects.toThrow(/not authorized/i);
  });

  it('lets a device send and hear its own messages only', async () => {
    const before = heard.length;
    const c = await plain(motor.userName, motor.password);
    const got: string[] = [];
    c.on('message', (t) => got.push(t));
    await c.subscribeAsync('devices/borewell-motor-01/command', { qos: 1 });
    await c.subscribeAsync(['#']).catch(() => undefined);
    await c.publishAsync('devices/borewell-motor-01/telemetry', '{"values":{"rpm":2}}');
    await waitFor(async () => heard.length === before + 1);
    await server.publishAsync('devices/ohss-overhead-tank/command', '{}');
    await server.publishAsync('devices/borewell-motor-01/command', '{}');
    await waitFor(async () => got.length > 0);
    await pause();
    expect(got).toEqual(['devices/borewell-motor-01/command']);
    c.publish('devices/ohss-overhead-tank/telemetry', '{"values":{"level":1}}');
    await pause();
    expect(heard).toHaveLength(before + 1);
    await c.endAsync(true);
  });
});

describe('taking access away', () => {
  it('a new password ends the old connection at once', async () => {
    const c = await device(motor.userName, motor.password);
    const closed = new Promise((ok) => c.once('close', () => ok(true)));
    const next = (await make('dev_motor')).json as typeof motor;
    expect(await Promise.race([closed, pause(3000)])).toBe(true);
    await expect(device(motor.userName, motor.password)).rejects.toThrow(/not authorized/i);
    motor = next;
    await (await device(motor.userName, motor.password)).endAsync();
  });

  it('an Admin can type the password; weak ones are refused, and only a slow hash is kept', async () => {
    const a = await signedIn(h, 'Admin', '*');
    const own = (devicePassword: string) => a.client.req('POST', '/api/manage/devices/dev_motor/connection', { password: a.user.password, reason: 'Client asked for it', devicePassword });
    for (const bad of ['', 'short1', 'onlyletters', '1234567890', 'aaaaaaaaaa1', 'with space 12', 'quote"1234567', 'back\\slash12', 'borewell-motor-01', 'é-letters-12']) expect((await own(bad)).status, bad).toBe(400);
    await (await device(motor.userName, motor.password)).endAsync(); // a refused one changes nothing
    const r = await own('Pump@House-2026');
    expect(r.status).toBe(200);
    await expect(device(motor.userName, motor.password)).rejects.toThrow(/not authorized/i);
    motor = r.json;
    expect(motor.password).toBe('Pump@House-2026');
    expect(await deviceSecrets(h.stores.db).hashOf('borewell-motor-01')).toMatch(/^scrypt\$/);
    await (await device(motor.userName, motor.password)).endAsync();
    await (await device(motor.userName, motor.password)).endAsync(); // the remembered check
    await expect(device(motor.userName, 'Pump@House-2027')).rejects.toThrow(/not authorized/i);
    const log = await a.client.req('GET', '/api/manage/audit');
    expect(log.text).toContain('chosen by the Admin');
    expect(log.text).not.toContain('Pump@House');
  });

  it('stops guessing: after ten wrong passwords even the right one has to wait, until the console makes a new one', async () => {
    const wrong = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => device(motor.userName, `Wrong-guess-${i}`)));
    expect(wrong.every((w) => w.status === 'rejected')).toBe(true);
    await expect(device(motor.userName, motor.password)).rejects.toThrow(/not authorized/i);
    motor = (await make('dev_motor')).json;
    await (await device(motor.userName, motor.password)).endAsync();
  });

  it('so does archiving the device', async () => {
    const c = await device(motor.userName, motor.password);
    const closed = new Promise((ok) => c.once('close', () => ok(true)));
    const a = await signedIn(h, 'Admin', '*');
    expect((await a.client.req('POST', '/api/manage/devices/dev_motor/archive', {})).status).toBe(200);
    expect(await Promise.race([closed, pause(3000)])).toBe(true);
    await expect(device(motor.userName, motor.password)).rejects.toThrow(/not authorized/i);
  });
});
