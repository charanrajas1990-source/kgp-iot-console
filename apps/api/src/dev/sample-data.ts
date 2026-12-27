/**
 * DEVELOPMENT AND DEMO ONLY: the sample sites and simulated devices from the client's reference HTML,
 * and simulated history for them. Every device is marked `simulated: true` and shows a "Simulated"
 * label. Both functions refuse to run in production.
 */
import { DeleteCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { getType, istDayKey, slugFromName } from '@kgp/shared';
import { SAMPLE_DEVICES, SAMPLE_RAW, SAMPLE_SITES, SIM_ENERGY_EPOCH, SIM_PLANTED, hash01, simulatedEnergy } from '@kgp/shared/sample-fleet';
import type { Config } from '../config.ts';
import { mapLimit } from '../domain/billing.ts';
import { rollupDay, rollupHour, summarizeRows } from '../domain/rollup.ts';
import { SlugTakenError } from '../store/devices.ts';
import type { Stores } from '../store/index.ts';
import type { TelemetryRow } from '../store/telemetry.ts';

function refuseProduction(config: Config) {
  if (config.production || !config.simulatorEnabled) {
    throw new Error('Simulated devices are only allowed in development or the demo (never APP_ENV=production).');
  }
}

/**
 * Development data only: the client's real firmware is legacy (plain ON/OFF, no reply). So the
 * console's confirmed path can be seen locally, the first controllable device of each type
 * speaks the JSON format with replies and allows remote reboot. The simulator answers both.
 */
const seen = new Set<string>();
const jsonDemo = new Set(SAMPLE_DEVICES.filter((d) => {
  if (!getType(d.typeKey)?.controllable || seen.has(d.typeKey)) return false;
  seen.add(d.typeKey);
  return true;
}).map((d) => d.slug));
const modeFor = (slug: string) => (jsonDemo.has(slug)
  ? { commandMode: 'json' as const, capabilities: { reboot: true, ota: true } }
  : { commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false } });

/** Adds the sample sites and simulated devices. Safe to run again. */
export async function seedSampleFleet(stores: Stores, config: Config): Promise<{ added: number; updated: number }> {
  refuseProduction(config);
  const now = new Date().toISOString();
  for (const s of SAMPLE_SITES) await stores.sites.put({ ...s, createdAt: now });
  let added = 0;
  let updated = 0;
  for (const d of SAMPLE_DEVICES) {
    try {
      await stores.devices.create({ ...d, expectedIntervalSec: config.defaultIntervalSec, ...modeFor(d.slug), simulated: true, createdAt: now });
      added++;
    } catch (err) {
      if (!(err instanceof SlugTakenError)) throw err;
      // Older seeds made every device legacy. Move the demo devices over, but only if nobody edited them.
      const prev = (await stores.devices.get(d.id))?.device;
      if (prev && prev.simulated && jsonDemo.has(d.slug) && ((prev.commandMode === 'legacy' && !prev.capabilities.reboot) || (prev.commandMode === 'json' && !prev.capabilities.ota))) {
        await stores.devices.update(prev, { ...prev, ...modeFor(d.slug) });
        updated++;
      }
    }
  }
  return { added, updated };
}

/**
 * Writes daily summaries from 1 Sep 2026 to yesterday and hourly summaries for the last
 * `hourlyDays` days, for simulated devices only. Meters follow the same fixed curve as the simulator
 * (see `simulatedEnergy`), including the two planted problems.
 */
export async function seedSampleHistory(stores: Stores, config: Config, opts: { now?: number; hourlyDays?: number; onDevice?: () => void; olderDayStepMin?: number } = {}): Promise<{ written: number; devices: number; from?: string; to?: string }> {
  refuseProduction(config);
  const now = opts.now ?? Date.now();
  const hourlyDays = opts.hourlyDays ?? 35;
  const onDevice = opts.onDevice;
  const today = istDayKey(new Date(now));
  const IST = 330 * 60_000;
  const STEP = 15 * 60_000;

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

    // Newest days first: when the demo fills history after it has started, recent charts fill first.
    await mapLimit([...days].reverse(), 6, async (day) => {
      if (d.slug === SIM_PLANTED.gapSlug && SIM_PLANTED.gapDays.includes(day)) return;
      const rows: TelemetryRow[] = [];
      // Days that only get a daily summary may be sampled less often (the demo uses 60 minutes to start fast).
      const hourly = days.indexOf(day) >= days.length - hourlyDays;
      const step = hourly ? STEP : (opts.olderDayStepMin ?? 15) * 60_000;
      for (let t = dayStart(day); t < dayStart(day) + 86400_000; t += step) {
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
      const updatedAt = new Date(now).toISOString();
      // One daily and up to 24 hourly summaries: one batch write per day (fast cold starts for the demo).
      const batch: Parameters<Stores['summaries']['putMany']>[0] = [
        { kind: 'D', item: { deviceId: d.id, bucket: day, ...daySum, messageCount: perDayMessages, updatedAt } },
      ];
      written++;
      if (hourly) {
        for (let h = 0; h < 24; h++) {
          const hourRows = rows.slice(h * 4, h * 4 + 4);
          const hourKey = `${day}T${String(h).padStart(2, '0')}`;
          batch.push({ kind: 'H', item: { deviceId: d.id, bucket: hourKey, ...summarizeRows(hourRows), messageCount: Math.round(perDayMessages / 24), updatedAt } });
        }
      }
      await stores.summaries.putMany(batch);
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
    onDevice?.();
  }
  return { written, devices: devices.length, from: days[0], to: days.at(-1) };
}
