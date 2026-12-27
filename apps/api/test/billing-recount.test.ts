/**
 * The bill, worked out a second time in another way: straight from the raw readings, in whole numbers, without any of
 * the console's own calculation. Both must agree to the paisa (first brief, "Billing").
 */
import { istMonthKey, monthDayKeys, prevMonthKey } from '@kgp/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { rollupDay, rollupHour } from '../src/domain/rollup.ts';
import { istHourKey } from '@kgp/shared';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
const LAST = prevMonthKey(istMonthKey(new Date()));
const DAYS = monthDayKeys(LAST);
const START = Date.parse(`${LAST}-01T00:00:00Z`) - 330 * 60_000; // midnight in India
const END = START + DAYS.length * 86_400_000;
const NOW = new Date();

/** Repeatable "random" numbers, so a failure can be looked at again. */
let seed = 20261227;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

/** Raw readings in whole Wh, from the day before the month to the day after it. */
type Raw = { t: number; wh: number };
const raw: Record<string, Raw[]> = {};
const times = () => { const out: number[] = []; for (let t = START - 86_400_000 + 7 * 60_000; t < Math.min(END + 86_400_000, NOW.getTime()); t += 2 * 3600_000 + Math.floor(rnd() * 600_000)) out.push(t); return out; };

async function store(id: string, metric: string, list: Raw[]) {
  raw[id] = list;
  const hours = new Set<string>();
  for (const [i, r] of list.entries()) {
    const at = new Date(r.t).toISOString();
    await h.stores.telemetry.put({ deviceId: id, at, receivedAt: at, values: { [metric]: r.wh / 1000 } }, `r${i}`);
    hours.add(istHourKey(new Date(r.t)));
  }
  for (const k of hours) await rollupHour(h.stores, id, k, NOW);
  for (const d of new Set([...hours].map((k) => k.slice(0, 10)))) await rollupDay(h.stores, id, d, NOW);
}

beforeAll(async () => {
  h = await startHarness({ bridge: false });
  await seedBasic(h.stores);
  const base = { expectedIntervalSec: 15, commandMode: 'json' as const, capabilities: { reboot: false, ota: false }, simulated: false, createdAt: '2026-01-01T00:00:00.000Z', siteId: 'site_a', network: 'WiFi' as const };
  for (const [id, typeKey] of [['b_light', 'street_light'], ['b_meter', 'smart_meter'], ['b_ev', 'ev_charger'], ['b_solar', 'solar']] as const) {
    await h.stores.devices.create({ ...base, id, slug: id.replace('_', '-'), name: id.toUpperCase(), typeKey });
  }
  // GST 18 %, and a rate that gives fractions of a paisa.
  await h.stores.tariffs.add({ id: 't1', effectiveFrom: `${LAST}-01`, ratePaisePerKwh: 763, fixedPaisePerDeviceMonth: 2550, gst: { enabled: true, rateBp: 1800, gstin: '37ABCDE1234F1Z5' }, createdAt: '2026-01-01T00:00:00.000Z', createdByName: 'test' });
  let reg = 123_456; await store('b_light', 'energy', times().map((t) => ({ t, wh: (reg += Math.floor(rnd() * 900)) })));
  // This meter was silent for three days in the middle; its register went on counting.
  let m = 9_876_543; const quiet = [START + 9 * 86_400_000, START + 12 * 86_400_000];
  await store('b_meter', 'energy', times().map((t) => ({ t, wh: (m += Math.floor(rnd() * 4000)) })).filter((r) => r.t < quiet[0]! || r.t >= quiet[1]!));
  // Charging sessions: rises for a few readings, then back to exactly zero.
  let s = 0; await store('b_ev', 'sessionEnergy', times().map((t) => { s = rnd() < 0.25 ? 0 : s + Math.floor(rnd() * 7000) + 5; return { t, wh: s }; }));
  let day = ''; let g = 0;
  await store('b_solar', 'generated', times().map((t) => { const d = new Date(t + 330 * 60_000).toISOString().slice(0, 10); if (d !== day) { day = d; g = 0; } else g += Math.floor(rnd() * 3000); return { t, wh: g }; }));
}, 60_000);
afterAll(async () => h?.stop());

/** The last reading before the month began, and all readings in the month. */
const inMonth = (id: string) => ({ before: raw[id]!.filter((r) => r.t < START).at(-1)!, list: raw[id]!.filter((r) => r.t >= START && r.t < END) });
const register = (id: string) => { const { before, list } = inMonth(id); return list.at(-1)!.wh - before.wh; };
const rises = (id: string) => { const { before, list } = inMonth(id); let last = before.wh; let sum = 0; for (const r of list) { if (r.wh > last) sum += r.wh - last; last = r.wh; } return sum; };
/** a × b ÷ c in whole numbers, halves up. */
const part = (a: number, b: number, c: number) => Number((2n * BigInt(a) * BigInt(b) + BigInt(c)) / (2n * BigInt(c)));

describe('the bill counted again from the raw readings', () => {
  it('agrees on every line, the tax and the total', async () => {
    const { client } = await signedIn(h, 'Admin', '*');
    const p = (await client.req('GET', `/api/billing/preview?month=${LAST}&site=site_a`)).json;
    let total = 0;
    for (const [id, wh] of [['b_light', register('b_light')], ['b_meter', register('b_meter')], ['b_ev', rises('b_ev')]] as const) {
      const line = p.lines.find((l: { deviceId: string }) => l.deviceId === id);
      const energy = part(wh, 763, 1000); const gst = part(energy + 2550, 18, 100);
      expect(wh, id).toBeGreaterThan(1000);
      expect({ id, usageWh: line.usageWh, energy: line.energyPaise, fixed: line.fixedPaise, gst: line.gstPaise, total: line.totalPaise, flags: line.flags })
        .toEqual({ id, usageWh: wh, energy, fixed: 2550, gst, total: energy + 2550 + gst, flags: [] });
      total += energy + 2550 + gst;
    }
    expect(p.totals.totalPaise).toBe(total);
    // Solar is reported apart and never billed.
    expect(p.generation).toEqual([expect.objectContaining({ deviceId: 'b_solar', generatedWh: rises('b_solar') })]);
    expect(p.lines.some((l: { deviceId: string }) => l.deviceId === 'b_solar')).toBe(false);
  });

  it('the issued invoice and the energy report say the same', async () => {
    const { client } = await signedIn(h, 'Admin', '*');
    const p = (await client.req('GET', `/api/billing/preview?month=${LAST}&site=site_a`)).json;
    await client.req('PUT', '/api/settings', { seller: { name: 'KGP Inovation', address: 'Test address', phone: '', email: '' } });
    const made = await client.req('POST', '/api/invoices', { month: LAST, siteId: 'site_a' });
    expect(made.status).toBeLessThan(300);
    const inv = await client.req('POST', `/api/invoices/${made.json.id}/issue`, { computedAt: made.json.computedAt });
    expect(inv.status, inv.text).toBe(200);
    expect(inv.json).toMatchObject({ status: 'issued', totals: p.totals });
    const rep = await client.req('GET', `/api/reports/table/energy?from=${DAYS[0]}&to=${DAYS.at(-1)}&site=site_a&group=month`);
    expect(rep.status, rep.text).toBe(200);
    const text = JSON.stringify(rep.json);
    for (const id of ['b_light', 'b_ev']) {
      const kwh = (id === 'b_ev' ? rises(id) : register(id)) / 1000;
      const near = (text.match(/\d+\.?\d*/g) ?? []).some((x) => Math.abs(Number(x) - kwh) < 0.006);
      expect(near, `${id} ${kwh} in the report`).toBe(true);
    }
  });
});
