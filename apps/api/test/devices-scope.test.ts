/**
 * Client scope section 1 (devices): password and reason to add, delete only a device with no
 * history, starter code per device, device information, map positions and the mode filter.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEVICE_TYPES, starterCode } from '@kgp/shared';
import { ingestTelemetry } from '../src/domain/ingest.ts';
import { Client, seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
let admin: Client;
let pw = '';
beforeAll(async () => {
  h = await startHarness();
  await seedBasic(h.stores);
  const s = await signedIn(h, 'Admin', '*');
  admin = s.client;
  pw = s.user.password;
});
afterAll(async () => h?.stop());

const dev = (o: Record<string, unknown> = {}) => ({
  name: 'TANUKU-SMART-DUSTBIN-02', typeKey: 'dustbin', siteId: 'site_a', network: 'LTE', expectedIntervalSec: 60,
  commandMode: 'json', capabilities: { reboot: true }, ...o,
});
const ingest = (slug: string, body: unknown) => ingestTelemetry(
  { stores: h.stores, live: h.hub, clock: () => new Date(), health: h.health },
  { topic: `devices/${slug}/telemetry`, payload: JSON.stringify(body) },
);

describe('adding and deleting devices', () => {
  it('asks for the password and a reason, and records the reason', async () => {
    expect((await admin.req('POST', '/api/manage/devices', dev())).json.errors[0]).toMatch(/reason/);
    const wrong = await admin.req('POST', '/api/manage/devices', dev({ confirm: { password: 'not-it', reason: 'New bin at the market' } }));
    expect(wrong.status).toBe(403);
    expect(await h.stores.devices.idForSlug('tanuku-smart-dustbin-02')).toBeNull();
    const ok = await admin.req('POST', '/api/manage/devices', dev({ lat: 16.7547, lng: 81.6803, confirm: { password: pw, reason: 'New bin at the market' } }));
    expect(ok.status).toBe(201);
    expect(ok.json.device).toMatchObject({ lat: 16.7547, lng: 81.6803, deletable: true });
    const { entries } = await h.stores.audit.month(new Date().toISOString().slice(0, 7));
    expect(entries.some((e) => e.action === 'Device added' && e.reason === 'New bin at the market')).toBe(true);
  });

  it('refuses a position outside the map', async () => {
    const r = await admin.req('POST', '/api/manage/devices', dev({ name: 'FAR-AWAY', lat: 95, lng: 81, confirm: { password: pw, reason: 'Test' } }));
    expect(r.status).toBe(400);
    expect(r.json.errors.join(' ')).toMatch(/Latitude/);
  });

  it('deletes a device that never reported, and frees its ID; refuses one with history', async () => {
    const id = (await h.stores.devices.idForSlug('tanuku-smart-dustbin-02'))!;
    expect((await admin.req('POST', `/api/manage/devices/${id}/delete`, { password: 'wrong', reason: 'Typed the ID wrongly' })).status).toBe(403);
    const del = await admin.req('POST', `/api/manage/devices/${id}/delete`, { password: pw, reason: 'Typed the ID wrongly' });
    expect(del.status).toBe(200);
    expect(await h.stores.devices.idForSlug('tanuku-smart-dustbin-02')).toBeNull();
    expect(await h.stores.devices.getMeta(id)).toBeNull();

    await ingest('ohss-overhead-tank', { values: { level: 50 } });
    const refused = await admin.req('POST', '/api/manage/devices/dev_tank/delete', { password: pw, reason: 'Try' });
    expect(refused.status).toBe(409);
    expect(refused.json.message).toMatch(/Archive it instead/);
    expect(await h.stores.devices.getMeta('dev_tank')).not.toBeNull();
  });

  it('only an Admin may delete', async () => {
    const op = await signedIn(h, 'Operator', '*');
    expect((await op.client.req('POST', '/api/manage/devices/dev_bin/delete', { password: op.user.password, reason: 'Not mine' })).status).toBe(403);
  });
});

describe('device information and mode', () => {
  it('keeps the firmware, SIM operator and signal the device sends, ignoring bad values', async () => {
    await ingest('borewell-motor-01', { values: { rpm: 1440 }, info: { fw: '1.4.2', sim: 'Jio', rssi: -71 } });
    let d = (await admin.req('GET', '/api/devices/dev_motor')).json.device;
    expect(d.info).toEqual({ firmware: '1.4.2', simOperator: 'Jio', signal: -71 });
    expect(d.mode).toBe('auto');
    await ingest('borewell-motor-01', { values: { rpm: 1440 }, info: { fw: '<script>', rssi: 40 } });
    d = (await admin.req('GET', '/api/devices/dev_motor')).json.device;
    expect(d.info).toEqual({ firmware: '1.4.2', simOperator: 'Jio', signal: -71 });
  });

  it('filters the fleet by mode', async () => {
    await h.stores.devices.setMode('dev_motor', 'on', new Date().toISOString());
    const on = (await admin.req('GET', '/api/fleet?mode=on')).json;
    expect(on.devices.map((x: { id: string }) => x.id)).toEqual(['dev_motor']);
    const auto = (await admin.req('GET', '/api/fleet?mode=auto')).json;
    expect(auto.devices.some((x: { id: string }) => x.id === 'dev_motor')).toBe(false);
  });

  it('a device without its own position takes its location\'s', async () => {
    await admin.req('PUT', '/api/manage/sites/site_b', { name: 'Palakollu', order: 2, position: { lat: 16.5167, lng: 81.7333 } });
    const bin = (await admin.req('GET', '/api/devices/dev_bin')).json.device;
    expect(bin).toMatchObject({ lat: 16.5167, lng: 81.7333 });
  });
});

describe('starter code', () => {
  it('is specific to the device ID, type and network, and holds no network secrets', async () => {
    const r = await admin.req('GET', '/api/devices/dev_bin/starter-code');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-disposition')).toMatch(/market-smart-dustbin-04\.ino/);
    const code = r.text;
    expect(code).toContain('const char* DEVICE_ID   = "market-smart-dustbin-04";');
    expect(code).toContain('devices/{id}/telemetry');
    expect(code).toContain('TINY_GSM_MODEM');
    expect(code).not.toContain('WIFI_PASSWORD');
    expect(code).toContain('values["fill"]');
    expect(code).toContain('const char* APN      = "";');
    // LTE: the board itself encrypts, on every port, and takes the time from the mobile network. Compiled by tools/device-code/check.sh.
    expect(code).toContain('SecureLink net(netPlain);');
    expect(code).toContain('if (!isSecure()) connectSSL(host, port);');
    expect(code).not.toContain('TinyGsmClientSecure');
    expect(code).not.toContain('configTime(');
    expect(code).not.toContain('mbedtls/');

    const wifi = (await admin.req('GET', '/api/devices/dev_tank/starter-code')).text;
    expect(wifi).toContain('WIFI_PASSWORD = "";');
    expect(wifi).not.toContain('TinyGsm');
    expect(wifi).toContain('WiFiClientSecure net;');
    expect(wifi).toContain('configTime(19800');
  });

  it('defines every name once, for every device type', () => {
    for (const typeKey of Object.keys(DEVICE_TYPES)) for (const network of ['WiFi', 'LTE'] as const) {
      const code = starterCode({ name: 'X', slug: 'x', typeKey, network, intervalSec: 30 }, { mqttHost: 'h', mqttPort: 8883, commandTopic: 'c/{slug}', statusTopic: 's/{slug}', telemetryTopic: 't/{slug}' });
      const names = [...code.matchAll(/^(?:const )?(?:String|float|bool|int|unsigned long|char\*) +(\w+) *=/gm)].map((m) => m[1]);
      expect(names.length).toBeGreaterThan(5);
      expect(names.filter((n, i) => names.indexOf(n) !== i), `${typeKey} ${network}`).toEqual([]);
    }
  });

  it('is for Admins and the device\'s vendor only', async () => {
    const viewer = await signedIn(h, 'Viewer', '*');
    expect((await viewer.client.req('GET', '/api/devices/dev_bin/starter-code')).status).toBe(403);
    const other = await signedIn(h, 'Vendor', [], { vendor: 'Someone Else' });
    expect((await other.client.req('GET', '/api/devices/dev_bin/starter-code')).status).toBe(404);
  });
});
