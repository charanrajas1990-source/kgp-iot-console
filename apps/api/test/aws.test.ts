/**
 * Phase 7: the AWS side of the API, run against the local database. AWS services themselves
 * (API Gateway, IoT Data Plane) are replaced by recording fakes.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { handleIotMessage, handleWsEvent, runScheduledWindow, type HandlerDeps } from '../src/aws/handlers.ts';
import { ApiGatewayLivePush, type WsSender } from '../src/aws/live-push.ts';
import { IotDataCommandPublisher } from '../src/aws/publisher.ts';
import { loadConfig } from '../src/config.ts';
import { issueWsTicket } from '../src/domain/auth.ts';
import { clientIp } from '../src/http/app.ts';
import { Client, createUser, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

class FakeSender implements WsSender {
  sent: { id: string; data: any }[] = [];
  closed: string[] = [];
  gone = new Set<string>();
  async post(id: string, data: string) {
    if (this.gone.has(id)) return 'gone' as const;
    this.sent.push({ id, data: JSON.parse(data) });
    return 'ok' as const;
  }
  async close(id: string) { this.closed.push(id); }
}

const VERIFY = 'v'.repeat(48);
let h: Harness;
let edge: Harness;
beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  edge = await startHarness({ bridge: false, env: { ORIGIN_VERIFY: VERIFY, PUBLIC_WS_URL: 'wss://abc123.execute-api.ap-south-1.amazonaws.com/live' } });
  await seedBasic(edge.stores);
}, 60_000);
afterAll(async () => { await h?.stop(); await edge?.stop(); });

function deps(sender = new FakeSender(), now = () => new Date()): { d: HandlerDeps; sender: FakeSender; push: ApiGatewayLivePush; published: { topic: string; payload: string }[] } {
  const push = new ApiGatewayLivePush(h.stores.ephemeral, sender, () => undefined, () => Date.now(), 0);
  const published: { topic: string; payload: string }[] = [];
  const config = loadConfig({ APP_ENV: 'test', DDB_ENDPOINT: 'http://127.0.0.1:1', WEB_ORIGIN: 'http://localhost:5173' });
  const d: HandlerDeps = {
    config, stores: h.stores, push, email: h.notifier.email, clock: now, log: () => undefined,
    publisher: { publish: async (topic, payload) => { published.push({ topic, payload }); } },
  };
  return { d, sender, push, published };
}

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('live updates through API Gateway WebSocket', () => {
  it('connects only from the console address with a fresh ticket, and stores the user\'s sites', async () => {
    const { d, sender } = deps();
    const u = await createUser(h.stores, 'Operator', ['site_b']);
    const user = (await h.stores.users.get(u.id))!;
    const session = { tokenHash: 'th-' + u.id, userId: u.id, csrfToken: 'c', createdAt: new Date().toISOString(), lastUsedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() };
    await h.stores.ephemeral.putSession(session);
    const ticket = await issueWsTicket({ stores: h.stores, config: d.config, clock: d.clock }, user, session);
    const ev = (o: Partial<{ origin: string; ticket: string }>) => ({ requestContext: { routeKey: '$connect', connectionId: 'conn-b' }, headers: o.origin ? { origin: o.origin } : {}, queryStringParameters: o.ticket ? { ticket: o.ticket } : null });

    expect(await handleWsEvent(d, sender, ev({ ticket }))).toEqual({ statusCode: 403 }); // no Origin
    expect(await handleWsEvent(d, sender, ev({ origin: 'https://evil.example', ticket }))).toEqual({ statusCode: 403 });
    expect(await handleWsEvent(d, sender, ev({ origin: 'http://localhost:5173', ticket: 'wrong' }))).toEqual({ statusCode: 401 });
    expect(await handleWsEvent(d, sender, ev({ origin: 'http://localhost:5173', ticket }))).toEqual({ statusCode: 200 });
    expect(await handleWsEvent(d, sender, ev({ origin: 'http://localhost:5173', ticket }))).toEqual({ statusCode: 401 }); // single use
    expect((await h.stores.ephemeral.wsConnections()).find((c) => c.connectionId === 'conn-b')).toMatchObject({ userId: u.id, siteIds: ['site_b'] });

    await handleWsEvent(d, sender, { requestContext: { routeKey: '$default', connectionId: 'conn-b' }, body: 'hello' });
    await handleWsEvent(d, sender, { requestContext: { routeKey: '$default', connectionId: 'conn-b' }, body: 'ping' });
    expect(sender.sent.map((x) => x.data.type)).toEqual(['hello', 'pong']);
  });

  it('sends each event only to connections allowed to see that site, and forgets browsers that left', async () => {
    const { push, sender } = deps();
    await h.stores.ephemeral.putWsConnection({ connectionId: 'conn-all', userId: 'usr_admin', siteIds: '*', connectedAt: new Date().toISOString() });
    await h.stores.ephemeral.putWsConnection({ connectionId: 'conn-gone', userId: 'usr_x', siteIds: ['site_a'], connectedAt: new Date().toISOString() });
    sender.gone.add('conn-gone');
    push.reading({ deviceId: 'dev_motor', siteId: 'site_a', at: 'x', receivedAt: new Date().toISOString(), values: { rpm: 1 } });
    await push.settle();
    expect(sender.sent.map((s) => s.id).sort()).toEqual(['conn-all']); // conn-b is site_b only
    expect((await h.stores.ephemeral.wsConnections()).map((c) => c.connectionId)).not.toContain('conn-gone');

    sender.sent = [];
    push.alert({ id: 'a1', siteId: 'site_b' } as never);
    await push.settle();
    expect(sender.sent.map((s) => s.id).sort()).toEqual(['conn-all', 'conn-b']);
  });

  it('closes every connection of a user whose rights changed', async () => {
    const { push, sender } = deps();
    const conns = await h.stores.ephemeral.wsConnections();
    const b = conns.find((c) => c.connectionId === 'conn-b')!;
    await push.closeUser(b.userId);
    expect(sender.closed).toEqual(['conn-b']);
    expect((await h.stores.ephemeral.wsConnections()).map((c) => c.connectionId)).not.toContain('conn-b');
    await handleWsEvent(deps().d, sender, { requestContext: { routeKey: '$disconnect', connectionId: 'conn-all' } });
    expect(await h.stores.ephemeral.wsConnections()).toEqual([]);
  });
});

describe('IoT rule → ingest', () => {
  it('takes the raw payload (base64) and stores and pushes the reading like locally', async () => {
    const { d, sender } = deps();
    await h.stores.ephemeral.putWsConnection({ connectionId: 'conn-a', userId: 'u', siteIds: ['site_a'], connectedAt: new Date().toISOString() });
    const r = await handleIotMessage(d, { topic: 'devices/borewell-motor-01/telemetry', body: b64(JSON.stringify({ values: { rpm: 1460 } })), receivedAt: Date.now() });
    expect(r).toBe('accepted');
    expect((await h.stores.devices.get('dev_motor'))?.state.values).toMatchObject({ rpm: 1460 });
    expect(sender.sent).toEqual([{ id: 'conn-a', data: expect.objectContaining({ type: 'readings' }) }]);
  });

  it('logs broken and plain-text messages as rejected, and ignores events of the wrong shape', async () => {
    const { d } = deps();
    expect(await handleIotMessage(d, { topic: 'devices/borewell-motor-01/telemetry', body: b64('ON'), receivedAt: Date.now() })).toBe('rejected');
    expect(await handleIotMessage(d, { topic: 'devices/new-thing/telemetry', body: b64('{"values":{"x":1}}'), receivedAt: Date.now() })).toBe('discovered');
    expect(await handleIotMessage(d, { topic: 7, body: 'x' } as never)).toBe('ignored');
  });

  it('sends device replies on the status topic to the command code', async () => {
    const { d } = deps();
    expect(await handleIotMessage(d, { topic: 'devices/borewell-motor-01/status', body: b64(JSON.stringify({ commandId: 'cmd_unknown', result: 'ok' })), receivedAt: Date.now() })).toBe('ignored');
  });
});

describe('timers', () => {
  it('runs the roll-up once, commands every second and offline alerts every 30 s within its window', async () => {
    let now = Date.now();
    const { d } = deps(new FakeSender(), () => new Date(now));
    const r = await runScheduledWindow(d, { windowMs: 55_000, sleep: async (ms) => { now += ms; } });
    expect(r.commandChecks).toBe(55);
    expect(r.offlineChecks).toBe(2);
  });
});

describe('commands in AWS', () => {
  it('publishes with QoS 0 and never retained', async () => {
    const sent: any[] = [];
    const p = new IotDataCommandPublisher({ send: async (c: any) => { sent.push(c.input); return {} as never; } } as never);
    await p.publish('devices/borewell-motor-01/telemetry/command', 'ON');
    expect(sent[0]).toMatchObject({ topic: 'devices/borewell-motor-01/telemetry/command', qos: 0, retain: false });
    expect(Buffer.from(sent[0].payload).toString()).toBe('ON');
    expect(() => IotDataCommandPublisher.create('https://evil.example.com', 'ap-south-1')).toThrow(/IOT_DATA_ENDPOINT/);
  });
});

describe('behind CloudFront', () => {
  it('refuses requests that did not come through CloudFront', async () => {
    const direct = await fetch(`${edge.apiUrl}/api/health`);
    expect(direct.status).toBe(403);
    const wrong = await fetch(`${edge.apiUrl}/api/health`, { headers: { 'x-kgp-origin-verify': 'w'.repeat(48) } });
    expect(wrong.status).toBe(403);
    const ok = await fetch(`${edge.apiUrl}/api/health`, { headers: { 'x-kgp-origin-verify': VERIFY } });
    expect(ok.status).toBe(200);
  });

  it('records the viewer address CloudFront gives, and hands out the live-update address', async () => {
    const u = await createUser(edge.stores, 'Viewer', ['site_a']);
    const c = new Client(edge.apiUrl);
    const viaCdn = { 'x-kgp-origin-verify': VERIFY, 'cloudfront-viewer-address': '203.0.113.9:51234' };
    const r = await c.req('POST', '/api/auth/login', { email: u.email, password: u.password }, viaCdn);
    expect(r.status).toBe(200);
    c.csrf = r.json.csrfToken;
    const month = (await edge.stores.audit.month(new Date().toISOString().slice(0, 7))).entries;
    expect(month.find((e: any) => e.action === 'Login' && e.userId === u.id)?.ip).toBe('203.0.113.9');
    const t = await c.req('POST', '/api/ws-ticket', undefined, viaCdn);
    expect(t.json.url).toBe('wss://abc123.execute-api.ap-south-1.amazonaws.com/live');
    // Locally there is no url: the browser uses /api/ws on the same address.
    const { client } = await signedIn(h, 'Viewer', ['site_a']);
    expect((await client.req('POST', '/api/ws-ticket')).json.url).toBeUndefined();
  });

  it('trusts the viewer-address header only behind CloudFront', () => {
    const req = { ip: '10.0.0.1', headers: { 'cloudfront-viewer-address': '2001:db8::7:443' } } as unknown as FastifyRequest;
    expect(clientIp(req, { originVerify: undefined })).toBe('10.0.0.1');
    expect(clientIp(req, { originVerify: VERIFY })).toBe('2001:db8::7');
  });

  it('will not start in production without the CloudFront secret', () => {
    const prod = { APP_ENV: 'production', WEB_ORIGIN: 'https://console.example.com', EMAIL_TRANSPORT: 'off' };
    expect(() => loadConfig(prod)).toThrow(/ORIGIN_VERIFY/);
    expect(loadConfig({ ...prod, ORIGIN_VERIFY: VERIFY }).originVerify).toBe(VERIFY);
    expect(loadConfig({ ...prod, REQUIRE_ORIGIN_VERIFY: 'false' }).production).toBe(true); // scripts and non-HTTP Lambdas
    expect(() => loadConfig({ ...prod, ORIGIN_VERIFY: VERIFY, SIMULATOR_ENABLED: 'true' })).toThrow(/development only/);
  });
});

describe('live messages health', () => {
  it('counts from the stored message log, so it is right whichever Lambda handled the messages', async () => {
    const { client } = await signedIn(h, 'Admin', '*');
    const r = await client.req('GET', '/api/manage/messages?minutes=10');
    expect(r.status).toBe(200);
    expect(r.json.health).toMatchObject({ accepted: 1, rejected: 1, discovered: 1, minutes: 10, capped: false });
    expect(r.json.health.lastMessageAt).toBeTruthy();
  });
});
