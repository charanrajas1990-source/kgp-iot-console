import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runUpdates, handleUpdateStatus } from '../src/domain/updates.ts';
import { ingestTelemetry } from '../src/domain/ingest.ts';
import { firmwareFile } from './firmware-file.ts';
import { seedBasic, signedIn, startHarness, waitFor, type Harness } from './harness.ts';

let h: Harness;
let admin: Awaited<ReturnType<typeof signedIn>>;
const sent: { slug: string; m: any }[] = [];
const upload = (typeKey: string, version: string, data = firmwareFile(version), over: object = {}) =>
  admin.client.req('POST', '/api/firmware', { typeKey, version, notes: 'Better readings', fileName: 'motor.ino.bin', data: data.toString('base64'), ...over });
const confirm = () => ({ password: admin.user.password, reason: 'Fixes the sensor' });
const push = (body: object) => admin.client.req('POST', '/api/updates', { waitMin: 15, confirm: confirm(), ...body });
const status = (slug: string, m: object) => handleUpdateStatus(h.updateDeps, `devices/${slug}/status`, JSON.stringify(m));

beforeAll(async () => {
  h = await startHarness();
  await seedBasic(h.stores);
  const base = { expectedIntervalSec: 15, commandMode: 'json' as const, capabilities: { reboot: true, ota: true }, simulated: true, createdAt: new Date().toISOString(), typeKey: 'motor', network: 'LTE' as const };
  for (const n of [1, 2, 3]) await h.stores.devices.create({ ...base, id: `m${n}`, slug: `m-${n}`, name: `M-${n}`, siteId: n === 3 ? 'site_b' : 'site_a' });
  admin = await signedIn(h, 'Admin', '*');
  h.publisher.on('message', (topic, p) => sent.push({ slug: topic.split('/')[1]!, m: JSON.parse(p.toString()) }));
  await h.publisher.subscribeAsync('devices/+/command');
}, 60_000);
afterAll(() => h.stop());

const reading = async (slug: string, fw: string) => {
  h.clock.now = new Date(h.clock.now.getTime() + 2000);
  await ingestTelemetry({ stores: h.stores, live: h.hub, clock: () => h.clock.now }, { topic: `devices/${slug}/telemetry`, payload: Buffer.from(JSON.stringify({ values: { rpm: 1440 }, info: { fw } })), receivedAt: h.clock.now });
};
const lastFor = (slug: string) => waitFor(async () => sent.filter((x) => x.slug === slug && x.m.action === 'ota').at(-1));

describe('firmware library', () => {
  it('accepts only a complete ESP32 application with the version inside', async () => {
    const good = firmwareFile('1.2.0');
    const bad = async (data: Buffer, words: RegExp, over: object = {}) => {
      const r = await upload('motor', '1.2.0', data, over);
      expect(r.status).toBe(400);
      expect(r.text).toMatch(words);
    };
    await bad(Buffer.from('hello'), /not a firmware file/);
    await bad(good.subarray(0, good.length - 60), /damaged/);
    const flipped = Buffer.from(good); flipped[1000]! ^= 1;
    await bad(flipped, /damaged/);
    await bad(firmwareFile('1.2.0', { chip: 9 }), /another chip \(ESP32-S3\)/);
    await bad(firmwareFile('1.1.9'), /not inside this file/);
    await bad(good, /\.bin file/, { fileName: 'motor.exe' });
    await bad(good, /three numbers/, { version: '2' });
    await bad(good, /what changed/, { notes: ' ' });
    expect((await upload('motor', '1.2.0')).status).toBe(201);
    expect((await upload('motor', '1.2.0')).text).toMatch(/already used/);
  });
  it('is for Admins only, and a version never pushed can be deleted', async () => {
    for (const role of ['Operator', 'Viewer', 'Vendor'] as const) {
      const o = await signedIn(h, role, ['site_a'], role === 'Vendor' ? { vendor: 'V' } : {});
      expect((await o.client.req('GET', '/api/firmware')).status).toBe(403);
      expect((await o.client.req('POST', '/api/updates', { firmwareId: 'motor-1.2.0', target: {}, waitMin: 15, confirm: confirm() })).status).toBe(403);
    }
    await upload('motor', '1.1.0', firmwareFile('1.1.0'));
    expect((await admin.client.req('DELETE', '/api/firmware/motor-1.1.0')).status).toBe(200);
  });
});

describe('pushing', () => {
  it('sends to a test device first, follows it to the new version, then to the rest', async () => {
    for (const s of ['m-1', 'm-2']) await reading(s, '1.0.0');
    const flag = (await admin.client.req('GET', '/api/devices/m1')).json.device;
    expect(flag.info.updateTo).toBe('1.2.0');
    const c = (await admin.client.req('GET', '/api/firmware/motor-1.2.0/devices')).json;
    expect(c.devices.map((d: any) => d.id)).toEqual(['m1', 'm2', 'm3']); // the plain-text motor is not offered
    expect(c.otherDevices).toBe(1);
    expect((await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['m1'] }, confirm: { password: 'x', reason: 'test it' } })).status).toBe(403);
    expect((await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['dev_tank'] } })).status).toBe(400);

    const r = await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['m1', 'm2'] }, testDeviceIds: ['m1'] });
    expect(r.status).toBe(201);
    const id = r.json.update.id;
    const { m } = await lastFor('m-1');
    expect(sent.some((x) => x.slug === 'm-2' && x.m.action === 'ota')).toBe(false);

    // the file, exactly, with no sign-in; not for another device or address
    const path = new URL(m.url).pathname;
    const f = await fetch(h.apiUrl + path);
    const file = Buffer.from(await f.arrayBuffer());
    expect(createHash('sha256').update(file).digest('hex')).toBe(m.sha256);
    expect((await fetch(h.apiUrl + path.replace('/m1/', '/m2/'))).status).toBe(404);
    expect((await fetch(h.apiUrl + path.slice(0, -4) + 'AAAA')).status).toBe(404);

    const stage = async () => (await admin.client.req('GET', `/api/updates/${id}`)).json.update.devices.find((d: any) => d.deviceId === 'm1');
    await status('m-2', { commandId: m.commandId, stage: 'installing' }); // another device cannot speak for it
    expect((await stage()).stage).toBe('starting');
    await status('m-1', { commandId: m.commandId, stage: 'downloading', progress: 40 });
    expect(await stage()).toMatchObject({ stage: 'downloading', progress: 40 });
    const all = (await admin.client.req('GET', '/api/network')).json.sites.flatMap((s: any) => s.stops);
    expect(all.find((d: any) => d.id === 'm1').info).toMatchObject({ updateStage: 'downloading', updateProgress: 40 });
    await status('m-1', { commandId: m.commandId, stage: 'installing' });
    expect((await fetch(h.apiUrl + path)).status).toBe(404); // used up
    expect((await admin.client.req('POST', `/api/updates/${id}/release`, { confirm: confirm() })).status).toBe(409);
    await runUpdates(h.updateDeps);
    expect((await stage()).stage).toBe('installing'); // not "updated" before the device says so
    await reading('m-1', '1.2.0');
    await runUpdates(h.updateDeps);
    expect((await stage()).stage).toBe('updated');

    await reading('m-2', '1.0.0');
    const rel = await admin.client.req('POST', `/api/updates/${id}/release`, { confirm: confirm() });
    expect(rel.status).toBe(200);
    const two = await lastFor('m-2');
    await status('m-2', { commandId: two.m.commandId, stage: 'failed', result: 'file_damaged' });
    const u = (await admin.client.req('GET', `/api/updates/${id}`)).json.update;
    expect(u.counts).toMatchObject({ updated: 1, failed: 1 });
    expect(u.devices.find((d: any) => d.deviceId === 'm2').detail).toBe('The device answered "file damaged".');
    expect((await admin.client.req('GET', '/api/alerts?status=active')).text).toContain('Update to 1.2.0 failed');

    // retry after the failure; this time it falls back to the old version
    expect((await admin.client.req('POST', `/api/updates/${id}/retry`, { deviceIds: ['m2'], confirm: confirm() })).status).toBe(200);
    const again = await waitFor(async () => { const x = sent.filter((y) => y.slug === 'm-2' && y.m.action === 'ota').at(-1)!; return x.m.commandId !== two.m.commandId && x; });
    await status('m-2', { commandId: again.m.commandId, stage: 'installing' });
    h.clock.now = new Date(h.clock.now.getTime() + 25_000);
    await reading('m-2', '1.0.0');
    await runUpdates(h.updateDeps);
    const back = (await admin.client.req('GET', `/api/updates/${id}`)).json.update.devices.find((d: any) => d.deviceId === 'm2');
    expect(back).toMatchObject({ stage: 'failed', tries: 2 });
    expect(back.detail).toContain('started again on version 1.0.0');
  });

  it('fails an offline device at once and a silent one after the waiting limit; a pushed version stays', async () => {
    const off = (await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['m3'] } })).json.update;
    expect(off.devices[0]).toMatchObject({ stage: 'failed' });
    expect(off.devices[0].detail).toContain('offline');
    expect(sent.some((x) => x.slug === 'm-3')).toBe(false);

    await reading('m-2', '1.0.0');
    const r = (await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['m2'] }, waitMin: 5 })).json.update;
    expect((await push({ firmwareId: 'motor-1.2.0', target: { deviceIds: ['m2'] } })).text).toMatch(/being updated already/);
    h.clock.now = new Date(h.clock.now.getTime() + 5 * 60_000 + 1000);
    await runUpdates(h.updateDeps);
    expect((await admin.client.req('GET', `/api/updates/${r.id}`)).json.update.devices[0].detail).toContain('within 5 minutes');
    expect((await admin.client.req('DELETE', '/api/firmware/motor-1.2.0')).status).toBe(409);
    const rep = await admin.client.req('GET', '/api/reports/table/firmware');
    expect(rep.text).toContain('Update history');
  });
});
