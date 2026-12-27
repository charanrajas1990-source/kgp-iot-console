/**
 * Data keeping (scope SEC-10, 11.4): once a day, records older than the chosen periods are deleted.
 * Detailed readings go first; their hourly and daily summaries stay for years. Commands, update jobs,
 * approvals and the audit log are never touched. Nothing is deleted that is not yet summarised: a
 * reading is at least a week old before it can go, and summaries are made within the hour.
 */
import { randomBytes } from 'node:crypto';
import { istDayKey, istHourKey } from '@kgp/shared';
import type { Config } from '../config.ts';
import type { Stores } from '../store/index.ts';
import { retentionOf } from './settings.ts';

export interface RetentionResult { readings: number; summaries: number; alerts: number; expired: number }

const DAY = 86_400_000;

export async function runRetention(deps: { stores: Stores; clock: () => Date; config: Pick<Config, 'rawRetentionDays'> }): Promise<RetentionResult | null> {
  const now = deps.clock();
  // One server copy a day. The mark is taken before the work, so two copies never do it together.
  if (!(await deps.stores.settings.claimDaily('RETENTION', istDayKey(now)))) return null;
  const plan = retentionOf(await deps.stores.settings.get(), deps.config);
  const readingsBefore = new Date(now.getTime() - plan.readingsDays * DAY).toISOString();
  const summariesBefore = new Date(now.getTime() - plan.summariesMonths * 30.44 * DAY);
  const alertsBefore = new Date(now.getTime() - plan.alertsMonths * 30.44 * DAY).toISOString();
  const out: RetentionResult = { readings: 0, summaries: 0, alerts: 0, expired: 0 };
  for (const site of await deps.stores.sites.list()) {
    for (const { device } of await deps.stores.devices.listBySite(site.id)) {
      out.readings += await deps.stores.telemetry.deleteBefore(device.id, readingsBefore);
      out.summaries += await deps.stores.summaries.deleteBefore('H', device.id, istHourKey(summariesBefore));
      out.summaries += await deps.stores.summaries.deleteBefore('D', device.id, istDayKey(summariesBefore));
    }
    out.alerts += await deps.stores.alerts.deleteBefore(site.id, alertsBefore);
  }
  if (out.readings + out.summaries + out.alerts > 0) {
    await deps.stores.audit.append({
      id: randomBytes(9).toString('base64url'), at: now.toISOString(), userName: 'Data keeping', action: 'Old records deleted', result: 'ok',
      detail: `${out.readings} readings, ${out.summaries} summaries, ${out.alerts} alerts past their keeping period`,
    });
  }
  return out;
}
