/** Photos of devices: who may set and see them, and what is refused. */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { PHOTO_SMALL_MAX_BYTES, photoPath } from '@kgp/shared';
import { Client, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
let admin: Awaited<ReturnType<typeof signedIn>>;
beforeAll(async () => { h = await startHarness({ bridge: false }); await seedBasic(h.stores); admin = await signedIn(h, 'Admin', '*'); });
afterAll(async () => h?.stop());

const jpeg = (n = 60) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]).toString('base64');
const photo = { full: jpeg(500), small: jpeg() };
const put = (body: unknown, who = admin.client, id = 'dev_tank') => who.req('PUT', `/api/manage/devices/${id}/photo`, body);
const where = '/api/devices/dev_tank/photo';

it('is stored, shown in both sizes, and only asked for again when it changed', async () => {
  expect((await admin.client.req('GET', where)).status).toBe(404);
  const { device } = (await put({ photo })).json;
  expect(device.photoAt).toBeTruthy();
  const shown = (await admin.client.req('GET', '/api/devices/dev_tank')).json.device;
  expect(shown.photoAt).toBe(device.photoAt);
  const r = await admin.client.req('GET', `/api${photoPath(shown, 'small')}`);
  expect([r.status, r.headers.get('content-type'), r.headers.get('cache-control'), r.headers.get('x-content-type-options')]).toEqual([200, 'image/jpeg', 'private, no-cache', 'nosniff']);
  expect((await admin.client.req('GET', `${where}?size=small`, undefined, { 'if-none-match': r.headers.get('etag')! })).status).toBe(304);
  expect((await admin.client.req('GET', '/api/fleet')).headers.get('cache-control')).toBe('no-store');
  // the lists carry only the date, never the picture
  expect((await admin.client.req('GET', '/api/fleet')).text).not.toContain(photo.small);
});

it('stays when the device is edited', async () => {
  const d = (await admin.client.req('GET', '/api/manage/devices/dev_tank')).json.device;
  const r = await admin.client.req('PUT', '/api/manage/devices/dev_tank', { name: d.name, typeKey: d.typeKey, siteId: d.siteId, network: d.network, expectedIntervalSec: 20, commandMode: d.commandMode, capabilities: d.capabilities });
  expect(r.json.device.photoAt).toBe(d.photoAt);
});

it('only people who reach the device see it, and only device managers change it', async () => {
  const siteId = (await admin.client.req('GET', '/api/devices/dev_tank')).json.device.siteId as string;
  const near = await signedIn(h, 'Viewer', [siteId]);
  const far = await signedIn(h, 'Viewer', [siteId === 'site_a' ? 'site_b' : 'site_a']);
  expect((await near.client.req('GET', where)).status).toBe(200);
  expect((await far.client.req('GET', where)).status).toBe(404);
  expect((await new Client(h.apiUrl).req('GET', where)).status).toBe(401);
  // a copy in the browser is no way around it
  expect((await far.client.req('GET', where, undefined, { 'if-none-match': (await near.client.req('GET', where)).headers.get('etag')! })).status).toBe(404);
  for (const role of ['Viewer', 'Operator', 'Vendor'] as const) expect((await put({ photo }, (await signedIn(h, role, '*')).client)).status, role).toBe(403);
});

it('refuses what is not a JPEG picture or is too large', async () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>').toString('base64');
  expect((await put({ photo: { full: svg, small: photo.small } })).status).toBe(400);
  expect((await put({ photo: { full: photo.full, small: svg } })).status).toBe(400);
  expect((await put({ photo: { full: photo.full, small: jpeg(PHOTO_SMALL_MAX_BYTES) } })).status).toBe(400);
  expect((await put({ photo: { full: 'no base64!', small: photo.small } })).status).toBe(400);
  expect((await put({ photo }, admin.client, 'no-such-device')).status).toBe(404);
});

it('can be taken away, and every change is in the audit log', async () => {
  expect((await put({ photo: null })).json.device.photoAt).toBeUndefined();
  expect((await admin.client.req('GET', where)).status).toBe(404);
  expect(await h.stores.devices.photo('dev_tank', 'full')).toBeNull();
  const log = (await admin.client.req('GET', '/api/manage/audit?pageSize=200')).text;
  expect(log).toContain('Photo added'); expect(log).toContain('Photo removed');
});
