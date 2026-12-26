import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financialYear, istMonthKey, monthDayKeys, nextMonthKey, prevMonthKey } from '@kgp/shared';
import { summarizeRows } from '../src/domain/rollup.ts';
import type { TelemetryRow } from '../src/store/telemetry.ts';
import { seedBasic, signedIn as signedInUser, startHarness, type Harness } from './harness.ts';

let h: Harness;
const signedIn = async (...a: Parameters<typeof signedInUser>) => (await signedInUser(...a)).client;
const LAST = prevMonthKey(istMonthKey(new Date()));
const BEFORE = prevMonthKey(LAST);
const NEXT = nextMonthKey(istMonthKey(new Date()));
const longAgo = '2026-01-01T00:00:00.000Z';

/** Writes daily summaries of one energy metric: `value(dayIndex, hour)` from the day before LAST to its end. */
async function writeDays(deviceId: string, metric: string, value: (i: number, hour: number) => number | undefined, month = LAST) {
  const keys = [monthDayKeys(prevMonthKey(month)).at(-1)!, ...monthDayKeys(month)];
  for (const [i, k] of keys.entries()) {
    const rows: TelemetryRow[] = [];
    for (const hr of [1, 12, 23]) {
      const v = value(i - 1, hr);
      if (v === undefined) continue;
      const at = new Date(Date.parse(`${k}T00:00:00Z`) - 330 * 60_000 + hr * 3600_000).toISOString();
      rows.push({ deviceId, at, receivedAt: at, values: { [metric]: v } });
    }
    if (rows.length) await h.stores.summaries.put('D', { deviceId, bucket: k, ...summarizeRows(rows), messageCount: 5760, updatedAt: '' });
  }
}

beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  const base = { expectedIntervalSec: 15, commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false }, simulated: true, createdAt: longAgo };
  await h.stores.devices.create({ ...base, id: 'dev_sl1', slug: 'sl-1', name: 'STREET-LIGHT-1', typeKey: 'street_light', siteId: 'site_a', network: 'WiFi' });
  await h.stores.devices.create({ ...base, id: 'dev_sm1', slug: 'sm-1', name: '=SMART-METER-1', typeKey: 'smart_meter', siteId: 'site_a', network: 'LTE' });
  await h.stores.devices.create({ ...base, id: 'dev_ev1', slug: 'ev-1', name: 'EV-1', typeKey: 'ev_charger', siteId: 'site_a', network: 'WiFi' });
  await h.stores.devices.create({ ...base, id: 'dev_pv1', slug: 'pv-1', name: 'SOLAR-1', typeKey: 'solar', siteId: 'site_a', network: 'WiFi' });
  await h.stores.devices.create({ ...base, id: 'dev_sl2', slug: 'sl-2', name: 'STREET-LIGHT-2', typeKey: 'street_light', siteId: 'site_b', network: 'LTE' });
  // Added after LAST ended: not on LAST's bill.
  await h.stores.devices.create({ ...base, createdAt: new Date().toISOString(), id: 'dev_sl3', slug: 'sl-3', name: 'STREET-LIGHT-NEW', typeKey: 'street_light', siteId: 'site_a', network: 'WiFi' });
  // 1 kWh a day, exactly: 100 kWh before the month → 130/131 at the end.
  await writeDays('dev_sl1', 'energy', (i, hr) => 100 + i + hr / 24);
  // Meter replaced on day 10: flagged.
  await writeDays('dev_sm1', 'energy', (i, hr) => (i < 10 ? 5000 + i * 20 + hr : (i - 10) * 20 + hr));
  // One 10 kWh session a day.
  await writeDays('dev_ev1', 'sessionEnergy', (_i, hr) => (hr === 12 ? 10 : 0));
  await writeDays('dev_pv1', 'generated', (_i, hr) => (hr === 1 ? 0 : hr === 12 ? 8 : 15));
  await writeDays('dev_sl2', 'energy', (i, hr) => 50 + i * 2 + hr / 12);
});
afterAll(async () => h?.stop());

const preview = (c: Awaited<ReturnType<typeof signedIn>>, site: string, month = LAST) => c.req('GET', `/api/billing/preview?month=${month}&site=${site}`);

describe('billing preview', () => {
  it('bills consumption and EV sessions, reports solar apart, and flags the reset meter', async () => {
    const op = await signedIn(h, 'Operator', '*');
    const r = await preview(op, 'site_a');
    expect(r.status).toBe(200);
    const p = r.json;
    expect(p.monthComplete).toBe(true);
    expect(p.tariff).toMatchObject({ ratePaisePerKwh: 750, fixedPaisePerDeviceMonth: 2500, builtIn: true });
    const by = Object.fromEntries(p.lines.map((l: { deviceId: string }) => [l.deviceId, l]));
    const days = monthDayKeys(LAST).length;
    // opening = last reading the day before (−1 + 23/24); closing = last day 23:00
    expect(by.dev_sl1.usageWh).toBe(days * 1000);
    expect(by.dev_sl1.flags).toEqual([]);
    expect(by.dev_sl1.energyPaise).toBe(Math.floor((days * 1000 * 750 * 2 + 1000) / 2000));
    expect(by.dev_sl1.fixedPaise).toBe(2500);
    expect(by.dev_ev1.usageWh).toBe(days * 10000);
    expect(by.dev_sm1.flags.map((f: { code: string }) => f.code)).toEqual(['meter_reset']);
    expect(by.dev_sm1.included).toBe(false);
    expect(by.dev_sl3).toBeUndefined();
    expect(p.generation).toEqual([expect.objectContaining({ deviceId: 'dev_pv1', generatedWh: days * 15000 })]);
    expect(p.lines.find((l: { deviceId: string }) => l.deviceId === 'dev_pv1')).toBeUndefined();
    expect(p.needsReview).toBe(1);
    expect(p.totals.totalPaise).toBe(by.dev_sl1.totalPaise + by.dev_ev1.totalPaise);
  });

  it('a site-limited user sees only their sites', async () => {
    const v = await signedIn(h, 'Viewer', ['site_b']);
    expect((await preview(v, 'site_b')).status).toBe(200);
    expect((await preview(v, 'site_a')).status).toBe(404);
  });
});

describe('tariffs', () => {
  it('only an Admin adds a tariff, and never for a month that has passed', async () => {
    const op = await signedIn(h, 'Operator', '*');
    const admin = await signedIn(h, 'Admin', '*');
    const body = { effectiveFrom: `${NEXT}-01`, ratePaisePerKwh: 800, fixedPaisePerDeviceMonth: 3000, gst: { enabled: false, rateBp: 1800 } };
    expect((await op.req('POST', '/api/tariffs', body)).status).toBe(403);
    expect((await admin.req('POST', '/api/tariffs', { ...body, effectiveFrom: `${LAST}-01` })).status).toBe(400);
    const bad = await admin.req('POST', '/api/tariffs', { ...body, gst: { enabled: true, rateBp: 1800, gstin: 'NOT-A-GSTIN' } });
    expect(bad.status).toBe(400);
    expect(bad.json.errors).toContain('Enter a valid 15-character GSTIN.');
    const r = await admin.req('POST', '/api/tariffs', body);
    expect(r.status).toBe(200);
    expect(r.json.tariffs.map((t: { effectiveFrom: string }) => t.effectiveFrom)).toEqual([`${NEXT}-01`]);
    expect((await admin.req('POST', '/api/tariffs', body)).status).toBe(400);
    // Last month's bill still uses the default.
    expect((await preview(op, 'site_a')).json.tariff.builtIn).toBe(true);
    const audit = (await h.stores.audit.month(istMonthKey(new Date()))).entries;
    expect(audit.some((e) => e.action === 'Tariff added')).toBe(true);
  });
});

describe('invoices', () => {
  it('a Viewer cannot make a bill; nothing is made for an unfinished month', async () => {
    const v = await signedIn(h, 'Viewer', '*');
    expect((await v.req('POST', '/api/invoices', { month: LAST, siteId: 'site_a' })).status).toBe(403);
    const op = await signedIn(h, 'Operator', '*');
    const r = await op.req('POST', '/api/invoices', { month: istMonthKey(new Date()), siteId: 'site_a' });
    expect(r.status).toBe(400);
  });

  it('draft → review → issue with a running number; issued invoices are locked', async () => {
    const op = await signedIn(h, 'Operator', ['site_a']);
    const admin = await signedIn(h, 'Admin', '*');
    let r = await op.req('POST', '/api/invoices', { month: LAST, siteId: 'site_a' });
    expect(r.status).toBe(201);
    let inv = r.json;
    expect(inv).toMatchObject({ status: 'draft', needsReview: 1, billTo: { name: 'Bhimavaram' }, seller: { name: 'KGP Inovation' } });
    // One invoice per site and month.
    expect((await op.req('POST', '/api/invoices', { month: LAST, siteId: 'site_a' })).status).toBe(409);

    // Cannot issue with a flagged line left.
    r = await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: inv.computedAt });
    expect(r.status).toBe(400);
    expect(r.json.errors.join(' ')).toMatch(/Review the flagged line/);

    // A decision needs a note; a stale page is refused.
    expect((await op.req('POST', `/api/invoices/${inv.id}/lines/dev_sm1/decision`, { computedAt: inv.computedAt, kind: 'bill', note: '' })).status).toBe(400);
    expect((await op.req('POST', `/api/invoices/${inv.id}/lines/dev_sm1/decision`, { computedAt: 'old', kind: 'bill', note: 'Meter replaced' })).status).toBe(409);
    r = await op.req('POST', `/api/invoices/${inv.id}/lines/dev_sm1/decision`, { computedAt: inv.computedAt, kind: 'bill', note: 'Meter replaced on site, rises checked' });
    expect(r.status).toBe(200);
    inv = r.json;
    const sm = inv.lines.find((l: { deviceId: string }) => l.deviceId === 'dev_sm1');
    expect(sm).toMatchObject({ included: true, decision: { kind: 'bill', note: 'Meter replaced on site, rises checked' } });
    expect(inv.needsReview).toBe(0);

    // The seller's address is needed before issuing.
    r = await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: inv.computedAt });
    expect(r.status).toBe(400);
    expect(r.json.errors.join(' ')).toMatch(/address in Settings/);
    const settings = (await admin.req('GET', '/api/settings')).json;
    expect((await admin.req('PUT', '/api/settings', { alertEmails: settings.alertEmails, seller: { name: 'KGP Inovation', address: 'Bhimavaram, Andhra Pradesh <b>', phone: '', email: '' } })).status).toBe(400);
    expect((await admin.req('PUT', '/api/settings', { alertEmails: settings.alertEmails, seller: { name: 'KGP Inovation', address: 'Test address, Bhimavaram', phone: '', email: '' } })).status).toBe(200);

    r = await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: inv.computedAt });
    expect(r.status).toBe(200);
    const fy = financialYear(new Date());
    expect(r.json).toMatchObject({ status: 'issued', number: `KGP/${fy}/0001`, seller: { address: 'Test address, Bhimavaram' } });
    const issued = r.json;

    // Locked.
    expect((await op.req('POST', `/api/invoices/${inv.id}/recalculate`, { computedAt: issued.computedAt })).status).toBe(409);
    expect((await op.req('POST', `/api/invoices/${inv.id}/lines/dev_sm1/decision`, { computedAt: issued.computedAt, kind: 'exclude', note: 'changed my mind' })).status).toBe(409);
    expect((await op.req('DELETE', `/api/invoices/${inv.id}`)).status).toBe(409);
    expect((await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: issued.computedAt })).status).toBe(409);

    // Later readings do not change it.
    await writeDays('dev_sl1', 'energy', (i, hr) => 100 + i * 2 + hr / 24);
    expect((await op.req('GET', `/api/invoices/${inv.id}`)).json.totals).toEqual(issued.totals);

    // Only an Admin voids, with a reason; then the month can be billed again with the next number.
    expect((await op.req('POST', `/api/invoices/${inv.id}/void`, { reason: 'Wrong meter reading' })).status).toBe(403);
    expect((await admin.req('POST', `/api/invoices/${inv.id}/void`, { reason: 'no' })).status).toBe(400);
    r = await admin.req('POST', `/api/invoices/${inv.id}/void`, { reason: 'Street light reading was wrong' });
    expect(r.json).toMatchObject({ status: 'void', number: `KGP/${fy}/0001`, voidReason: 'Street light reading was wrong' });
    r = await op.req('POST', '/api/invoices', { month: LAST, siteId: 'site_a' });
    expect(r.status).toBe(201);
    const again = r.json;
    const decided = await op.req('POST', `/api/invoices/${again.id}/lines/dev_sm1/decision`, { computedAt: again.computedAt, kind: 'exclude', note: 'Bill separately after site visit' });
    r = await op.req('POST', `/api/invoices/${again.id}/issue`, { computedAt: decided.json.computedAt });
    expect(r.status).toBe(200);
    expect(r.json.number).toBe(`KGP/${fy}/0002`);

    const list = (await op.req('GET', `/api/invoices?month=${LAST}`)).json.invoices;
    expect(list.map((i: { status: string }) => i.status).sort()).toEqual(['issued', 'void']);
    const audit = (await h.stores.audit.month(istMonthKey(new Date()))).entries.map((e) => e.action);
    for (const a of ['Invoice draft made', 'Invoice line reviewed', 'Invoice issued', 'Invoice voided']) expect(audit).toContain(a);
  });

  it('issuing re-checks the readings: a draft made on old data is refused until recalculated', async () => {
    const op = await signedIn(h, 'Operator', '*');
    let inv = (await op.req('POST', '/api/invoices', { month: LAST, siteId: 'site_b' })).json;
    await writeDays('dev_sl2', 'energy', (i, hr) => 50 + i * 3 + hr / 12);
    let r = await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: inv.computedAt });
    expect(r.status).toBe(409);
    expect(r.json.message).toMatch(/Recalculate/);
    inv = (await op.req('POST', `/api/invoices/${inv.id}/recalculate`, { computedAt: inv.computedAt })).json;
    r = await op.req('POST', `/api/invoices/${inv.id}/issue`, { computedAt: inv.computedAt });
    expect(r.status).toBe(200);
    expect(r.json.number).toMatch(/\/0003$/);
  });

  it('a draft can be deleted; other sites’ invoices stay hidden; CSV is formula-safe', async () => {
    const op = await signedIn(h, 'Operator', '*');
    const inv = (await op.req('POST', '/api/invoices', { month: BEFORE, siteId: 'site_a' })).json;
    expect(inv.status).toBe('draft');
    const csv = await op.req('GET', `/api/invoices/${inv.id}/csv`);
    expect(csv.headers.get('content-type')).toMatch(/text\/csv/);
    expect(csv.json).toContain(`"'=SMART-METER-1"`);
    expect((await op.req('DELETE', `/api/invoices/${inv.id}`)).status).toBe(204);
    expect((await op.req('GET', `/api/invoices/${inv.id}`)).status).toBe(404);

    const bOnly = await signedIn(h, 'Viewer', ['site_b']);
    const list = (await bOnly.req('GET', `/api/invoices?month=${LAST}`)).json.invoices;
    expect(list.every((i: { siteId: string }) => i.siteId === 'site_b')).toBe(true);
    const aInv = (await op.req('GET', `/api/invoices?month=${LAST}`)).json.invoices.find((i: { siteId: string }) => i.siteId === 'site_a');
    expect((await bOnly.req('GET', `/api/invoices/${aInv.id}`)).status).toBe(404);
    expect((await bOnly.req('GET', `/api/invoices/${aInv.id}/csv`)).status).toBe(404);
  });
});

describe('reports and analytics', () => {
  it('monthly report and CSV cover only the user’s sites', async () => {
    const bOnly = await signedIn(h, 'Viewer', ['site_b']);
    const r = await bOnly.req('GET', `/api/reports/monthly?month=${LAST}`);
    expect(r.status).toBe(200);
    expect(r.json.rows.map((x: { siteId: string }) => x.siteId).every((s: string) => s === 'site_b')).toBe(true);
    const row = r.json.rows.find((x: { deviceId: string }) => x.deviceId === 'dev_sl2');
    expect(row.energy.role).toBe('consumption');
    expect(row.messages).toBe(5760 * monthDayKeys(LAST).length);
    expect(row.completenessPct).toBe(100);
    expect((await bOnly.req('GET', `/api/reports/monthly?month=${LAST}&site=site_a`)).status).toBe(404);
    const csv = await bOnly.req('GET', `/api/reports/monthly.csv?month=${LAST}`);
    expect(csv.json.split('\r\n')[0]).toContain('Completeness %');
    expect(csv.json).not.toContain('SMART-METER');
  });

  it('readings CSV is limited to 31 days and to the user’s sites', async () => {
    const at = new Date(Date.now() - 3600_000).toISOString();
    await h.stores.telemetry.put({ deviceId: 'dev_tank', at, receivedAt: at, values: { level: 64 } }, 'r1');
    const a = await signedIn(h, 'Viewer', ['site_a']);
    const from = new Date(Date.now() - 2 * 86400_000).toISOString();
    const to = new Date().toISOString();
    const ok = await a.req('GET', `/api/devices/dev_tank/readings.csv?from=${from}&to=${to}`);
    expect(ok.status).toBe(200);
    expect(ok.json).toContain('64');
    expect((await a.req('GET', `/api/devices/dev_tank/readings.csv?from=2026-01-01T00:00:00Z&to=${to}`)).status).toBe(400);
    expect((await a.req('GET', `/api/devices/dev_bin/readings.csv?from=${from}&to=${to}`)).status).toBe(404);
  });

  it('energy trend and device comparison', async () => {
    const a = await signedIn(h, 'Viewer', '*');
    const e = await a.req('GET', '/api/analytics/energy?days=30');
    expect(e.status).toBe(200);
    expect(e.json.days).toHaveLength(30);
    expect((await a.req('GET', '/api/analytics/energy?days=12')).status).toBe(400);
    expect((await a.req('GET', '/api/analytics/compare?devices=dev_sl1,dev_sm1&metric=energy&days=30')).status).toBe(400);
    const c = await a.req('GET', '/api/analytics/compare?devices=dev_sl1,dev_sl2&metric=energy&days=30');
    expect(c.status).toBe(200);
    expect(c.json.series.map((s: { label: string }) => s.label)).toEqual(['STREET-LIGHT-1', 'STREET-LIGHT-2']);
    const b = await signedIn(h, 'Viewer', ['site_b']);
    expect((await b.req('GET', '/api/analytics/compare?devices=dev_sl1,dev_sl2&metric=energy&days=30')).status).toBe(404);
    // Fleet mix counts each site separately, and only the user's sites.
    const all = (await a.req('GET', '/api/analytics/fleet-mix')).json;
    const siteA = all.bySite.find((x: { siteId: string }) => x.siteId === 'site_a');
    const siteB = all.bySite.find((x: { siteId: string }) => x.siteId === 'site_b');
    expect(siteA.total + siteB.total).toBe(all.all.total);
    expect(siteB.total).toBe(2);
    const mine = (await b.req('GET', '/api/analytics/fleet-mix')).json;
    expect(mine.bySite.map((x: { siteId: string }) => x.siteId)).toEqual(['site_b']);
    expect(mine.all.total).toBe(2);
  });
});
