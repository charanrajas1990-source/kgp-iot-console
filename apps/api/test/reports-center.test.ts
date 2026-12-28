/** Scope 4: the seven reports. Totals match the readings, filters hold, and nobody sees others' devices. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { REPORT_KEYS, type ReportDto } from '@kgp/shared';
import { bucketOf, offlinePeriods } from '../src/domain/report-center.ts';
import { joinPresence, rollupDay, rollupHour } from '../src/domain/rollup.ts';
import type { Device } from '../src/store/devices.ts';
import { signedIn, startHarness, type Client, type Harness } from './harness.ts';

let h: Harness;
let admin: Client; let vendor: Client; let op: Client;
const DAY = '2026-11-10';
const t = (hhmm: string, day = DAY) => new Date(`${day}T${hhmm}:00+05:30`).toISOString();
const base = { simulated: true, createdAt: t('00:00', '2026-11-01'), network: 'LTE' as const, expectedIntervalSec: 600, commandMode: 'json' as const, capabilities: { reboot: true, ota: false } };
const devices: Device[] = [
  { ...base, id: 'r_meter', slug: 'meter-1', name: 'METER-1', typeKey: 'smart_meter', siteId: 'site_a', vendor: 'Acme' },
  { ...base, id: 'r_solar', slug: 'solar-1', name: 'SOLAR-1', typeKey: 'solar', siteId: 'site_a' },
  { ...base, id: 'r_tank', slug: 'tank-1', name: 'TANK-1', typeKey: 'tank', siteId: 'site_b' },
];
/** A reading every 10 minutes from 00:00 to 24:00, leaving out some hours. */
async function day(id: string, date: string, value: (i: number) => Record<string, number>, silentHours: number[] = []) {
  for (let i = 0; i < 144; i++) {
    if (silentHours.includes(Math.floor(i / 6))) continue;
    const at = new Date(Date.parse(t('00:00', date)) + i * 600_000).toISOString();
    await h.stores.telemetry.put({ deviceId: id, at, receivedAt: at, values: value(i) }, String(i));
  }
  for (let hr = 0; hr < 24; hr++) await rollupHour(h.stores, id, `${date}T${String(hr).padStart(2, '0')}`, new Date(), 1800);
  await rollupDay(h.stores, id, date, new Date(), 1800);
  const last = new Date(Date.parse(t('00:00', date)) + 143 * 600_000).toISOString();
  await h.stores.devices.applyReading(id, last, last, value(143));
}
const get = async (c: Client, report: string, q = '') => {
  const r = await c.req('GET', `/api/reports/table/${report}?from=2026-11-10&to=2026-11-11${q}`);
  return { status: r.status, body: r.json as ReportDto };
};

beforeAll(async () => {
  h = await startHarness();
  await h.stores.sites.put({ id: 'site_a', name: 'Bhimavaram', order: 1, createdAt: base.createdAt });
  await h.stores.sites.put({ id: 'site_b', name: 'Palakollu', order: 2, createdAt: base.createdAt });
  for (const d of devices) await h.stores.devices.create(d);
  await day('r_meter', '2026-11-09', () => ({ energy: 100 }));
  await day('r_meter', DAY, (i) => ({ energy: 100 + i * 0.1, voltage: 230 }));
  await day('r_meter', '2026-11-11', (i) => ({ energy: 114.3 + i * 0.05, voltage: 220 }));
  await day('r_solar', DAY, (i) => ({ generated: i < 72 ? i * 0.1 : 7.1 }));
  await day('r_tank', DAY, (i) => ({ level: i % 2 ? 40 : 60 }), [5, 6]);
  await day('r_tank', '2026-11-11', () => ({ level: 50 }));
  admin = (await signedIn(h, 'Admin', '*')).client;
  vendor = (await signedIn(h, 'Vendor', '*', { vendor: 'Acme' })).client;
  op = (await signedIn(h, 'Operator', ['site_b'])).client;
}, 90_000);
afterAll(async () => h?.stop());

describe('pure rules', () => {
  it('weeks start on Monday', () => {
    expect(bucketOf('2026-11-11', 'week').key).toBe('2026-11-09');
    expect(bucketOf('2026-11-09', 'week').key).toBe('2026-11-09');
    expect(bucketOf('2026-11-11', 'month')).toEqual({ key: '2026-11', label: 'Nov 2026' });
  });
  it('an offline period starts when the console would call the device offline', () => {
    const p = joinPresence([{ firstAt: t('00:00'), lastAt: t('01:00'), gaps: [] }, { firstAt: t('03:00'), lastAt: t('04:00'), gaps: [] }], 1800)!;
    const off = offlinePeriods(p, Date.parse(t('00:00')), Date.parse(t('04:10')), 1800);
    expect(off).toEqual([{ from: Date.parse(t('01:30')), to: Date.parse(t('03:00')), ongoing: false }]);
    expect(offlinePeriods(undefined, 0, 1000, 10)).toEqual([{ from: 0, to: 1000, ongoing: true }]);
  });
});

describe('reports', () => {
  it('energy totals equal the rise of the counters', async () => {
    const { body } = await get(admin, 'energy');
    const [days, per] = body.sections;
    // 14.3 kWh on the 10th; then 114.3 → 121.45 on the 11th.
    expect(days!.rows.map((r) => r[2])).toEqual([14.3, 7.15]);
    expect(days!.total![2]).toBe(21.45);
    expect(days!.total![4]).toBe(7.1);
    expect(per!.rows.find((r) => r[0] === 'METER-1')![3]).toBe(21.45);
    expect(body.notes.join()).toContain('SOLAR-1');
    const month = await get(admin, 'energy', '&group=month');
    expect(month.body.sections[0]!.rows).toHaveLength(1);
    expect(month.body.sections[0]!.rows[0]![2]).toBe(21.45);
  });
  it('uptime lists the silent hours of a device', async () => {
    const { body } = await get(admin, 'uptime', '&device=r_tank');
    // Last message 04:50, offline from 05:20, back at 07:00.
    expect(body.sections[1]!.rows).toEqual([['TANK-1', 'Palakollu', t('05:20'), t('07:00'), 6000]]);
    expect(body.sections[0]!.rows[0]![3]).toBeCloseTo(100 * (1 - 100 / 2880), 1);
  });
  it('readings give minimum, average and maximum', async () => {
    const { body } = await get(admin, 'readings', '&type=tank');
    const row = body.sections[0]!.rows.find((r) => r[1] === 'Water Level')!;
    expect(row.slice(3, 6)).toEqual([40, 50, 60]);
    expect(row[6]).toBe(132 + 144);
  });
  it('inventory counts add up', async () => {
    const { body } = await get(admin, 'inventory');
    expect(body.sections[0]!.rows).toHaveLength(3);
    expect(body.sections[2]!.rows).toEqual([['Bhimavaram', 0, 2, 2], ['Palakollu', 0, 1, 1]]);
  });
  it('every report opens for every role and holds only the devices that person sees', async () => {
    for (const key of REPORT_KEYS) {
      const a = await get(admin, key); const v = await get(vendor, key); const o = await get(op, key);
      expect([a.status, v.status, o.status], key).toEqual([200, 200, 200]);
      expect(JSON.stringify(v.body), key).not.toMatch(/SOLAR-1|TANK-1/);
      expect(JSON.stringify(o.body), key).not.toMatch(/SOLAR-1|METER-1/);
    }
    expect((await get(op, 'readings', '&device=r_meter')).status).toBe(404);
    expect((await get(op, 'readings', '&site=site_a')).status).toBe(404);
  });
  it('refuses bad periods', async () => {
    expect((await admin.req('GET', '/api/reports/table/alerts?from=2026-11-12&to=2026-11-10')).status).toBe(400);
    expect((await admin.req('GET', '/api/reports/table/alerts?from=2020-01-01&to=2026-11-10')).status).toBe(400);
    expect((await admin.req('GET', '/api/reports/table/nothing')).status).toBe(400);
  });
});

describe('fleet summary', () => {
  const value = (b: ReportDto, metric: string) => b.sections[0]!.rows.find((r) => r[0] === metric)?.[1];
  it('counts devices and measured energy, and agrees with the energy report', async () => {
    const r = await get(admin, 'summary');
    expect(r.status).toBe(200);
    expect(value(r.body, 'Total devices')).toBe('3');
    const used = (await get(admin, 'energy')).body.sections[1]!.rows.reduce((n, x) => n + (Number(x[3]) || 0), 0);
    expect(value(r.body, 'Energy used in the period')).toBe(`${Math.round(used * 100) / 100} kWh`);
    expect(r.body.sections[1]!.rows.map((x) => x[0]).sort()).toEqual(['METER-1', 'SOLAR-1', 'TANK-1']);
  });
  it('shows only the devices the person may see', async () => {
    const o = await get(op, 'summary');
    expect(value(o.body, 'Total devices')).toBe('1');
    expect(o.body.sections[1]!.rows.map((x) => x[0])).toEqual(['TANK-1']);
    expect(value(o.body, 'Energy used in the period')).toBe('No readings');
    expect((await get(vendor, 'summary')).body.sections[1]!.rows.map((x) => x[0])).toEqual(['METER-1']);
  });
});
