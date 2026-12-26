/**
 * Development only: fills in simulated history so billing, reports and analytics have finished
 * months to work on. Writes daily summaries from 1 Sep 2026 to yesterday and hourly summaries for
 * the last 35 days, for simulated devices only. Meters follow the same fixed curve as the simulator
 * (see `simulatedEnergy`), including the two planted problems. Refuses to run in production.
 *
 *   pnpm --filter @kgp/api seed-history
 */
import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getType, istDayKey } from '@kgp/shared';
import { SAMPLE_RAW, SIM_ENERGY_EPOCH, SIM_PLANTED, hash01, simulatedEnergy } from '@kgp/shared/sample-fleet';
import { slugFromName } from '@kgp/shared';
import { loadConfig } from '../config.ts';
import { rollupDay, rollupHour, summarizeRows } from '../domain/rollup.ts';
import { mapLimit } from '../domain/billing.ts';
import { createStores } from '../store/index.ts';
import type { TelemetryRow } from '../store/telemetry.ts';

const config = loadConfig();
if (config.production || !config.simulatorEnabled) {
  console.error('Simulated history is only allowed in development (APP_ENV=local, SIMULATOR_ENABLED=true).');
  process.exit(1);
}
const stores = createStores(config);
const now = Date.now();
const today = istDayKey(new Date(now));
const IST = 330 * 60_000;
const STEP = 15 * 60_000;
const HOURLY_DAYS = 35;

const days: string[] = [];
for (let d = SIM_ENERGY_EPOCH; istDayKey(new Date(d)) < today; d += 86400_000) days.push(istDayKey(new Date(d)));
const dayStart = (day: string) => Date.parse(`${day}T00:00:00Z`) - IST;

const sites = await stores.sites.list();
const devices = (await Promise.all(sites.map((s) => stores.devices.listBySite(s.id)))).flat().map((d) => d.device).filter((d) => d.simulated && !d.archivedAt);
const firstDay = new Date(SIM_ENERGY_EPOCH).toISOString();

let written = 0;
for (const d of devices) {
  const type = getType(d.typeKey);
  const raw = SAMPLE_RAW.find((r) => slugFromName(r.name) === d.slug);
  if (!type || !raw) continue;
  // History starts before the device was "added" locally; move the added date back so months count it.
  if (d.createdAt > firstDay) await stores.devices.update(d, { ...d, createdAt: firstDay });
  const numeric = type.metrics.filter((m) => m.kind === 'number');
  const perDayMessages = Math.round((86400 / d.expectedIntervalSec) * (0.96 + hash01(`${d.slug}|msg`) * 0.035));

  await mapLimit(days, 6, async (day) => {
    if (d.slug === SIM_PLANTED.gapSlug && SIM_PLANTED.gapDays.includes(day)) return;
    const rows: TelemetryRow[] = [];
    for (let t = dayStart(day); t < dayStart(day) + 86400_000; t += STEP) {
      const at = new Date(t + 30_000).toISOString();
      const values: Record<string, number> = {};
      for (const m of numeric) {
        const e = simulatedEnergy(d.slug, m.key, t + 30_000);
        if (e !== undefined) { values[m.key] = e; continue; }
        const base = Number(raw.values[m.key]);
        if (!Number.isFinite(base)) continue;
        // Other readings wander around the sample value, within the type's scale.
        const [lo, hi] = m.scale ?? [Math.min(0, base * 0.5), Math.max(1, base * 1.5)];
        const wave = Math.sin((t / 3600_000 / 24) * 2 * Math.PI + hash01(`${d.slug}|${m.key}`) * 6) * 0.06;
        const noise = (hash01(`${d.slug}|${m.key}|${t}`) - 0.5) * 0.04;
        const v = Math.min(hi, Math.max(lo, base + (hi - lo) * (wave + noise)));
        values[m.key] = Math.round(v * 10 ** m.decimals) / 10 ** m.decimals;
      }
      rows.push({ deviceId: d.id, at, receivedAt: at, values });
    }
    const daySum = summarizeRows(rows);
    await stores.summaries.put('D', { deviceId: d.id, bucket: day, ...daySum, messageCount: perDayMessages, updatedAt: new Date(now).toISOString() });
    written++;
    if (days.indexOf(day) >= days.length - HOURLY_DAYS) {
      for (let h = 0; h < 24; h++) {
        const hourRows = rows.slice(h * 4, h * 4 + 4);
        const hourKey = `${day}T${String(h).padStart(2, '0')}`;
        await stores.summaries.put('H', { deviceId: d.id, bucket: hourKey, ...summarizeRows(hourRows), messageCount: Math.round(perDayMessages / 24), updatedAt: new Date(now).toISOString() });
      }
    }
  });

  // Today's earlier readings of metered devices came from the old simulator and do not match the
  // curve; remove them so the meter does not appear to go backwards (development data only).
  if (type.energy) {
    const from = new Date(dayStart(today)).toISOString();
    let start: Record<string, unknown> | undefined;
    do {
      const r = await stores.db.doc.send(new QueryCommand({
        TableName: stores.db.t.telemetry, KeyConditionExpression: 'PK = :d AND SK >= :a',
        ExpressionAttributeValues: { ':d': d.id, ':a': `T#${from}` }, ExclusiveStartKey: start,
      }));
      for (const i of r.Items ?? []) {
        const v = (i.values as Record<string, unknown> | undefined)?.[type.energy.metric];
        const expected = simulatedEnergy(d.slug, type.energy.metric, Date.parse(i.at as string));
        if (typeof v === 'number' && expected !== undefined && Math.abs(v - expected) > 0.05) {
          await stores.db.doc.send(new DeleteCommand({ TableName: stores.db.t.telemetry, Key: { PK: i.PK, SK: i.SK } }));
        }
      }
      start = r.LastEvaluatedKey;
    } while (start);
    for (let h = 0; h < 24; h++) {
      const hourKey = `${today}T${String(h).padStart(2, '0')}`;
      await stores.db.doc.send(new DeleteCommand({ TableName: stores.db.t.summaries, Key: { PK: `${d.id}#H`, SK: hourKey } }));
      await rollupHour(stores, d.id, hourKey, new Date(now));
    }
    await stores.db.doc.send(new DeleteCommand({ TableName: stores.db.t.summaries, Key: { PK: `${d.id}#D`, SK: today } }));
    await rollupDay(stores, d.id, today, new Date(now));
  }
  process.stdout.write('.');
}
console.log(`\nWrote ${written} simulated device-days (${days[0]} to ${days.at(-1)}) for ${devices.length} simulated devices.`);

