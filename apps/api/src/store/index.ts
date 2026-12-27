import type { Config } from '../config.ts';
import { AlertRepo, SettingsRepo } from './alerts.ts';
import { AuditRepo, DiscoveredRepo } from './audit.ts';
import { InvoiceRepo, TariffRepo } from './billing.ts';
import { CommandRepo } from './commands.ts';
import { createDb, type Db } from './db.ts';
import { DeviceRepo, SiteRepo } from './devices.ts';
import { EphemeralRepo } from './ephemeral.ts';
import { SummaryRepo, TelemetryRepo } from './telemetry.ts';
import { UserRepo } from './users.ts';
import { ApprovalRepo } from './approvals.ts';
import { UpdateRepo } from './updates.ts';
import { PushRepo } from './push.ts';
import { AutoRuleRepo, RebootScheduleRepo, ScheduleRepo } from './automation.ts';

export interface Stores {
  db: Db;
  sites: SiteRepo;
  devices: DeviceRepo;
  telemetry: TelemetryRepo;
  summaries: SummaryRepo;
  users: UserRepo;
  ephemeral: EphemeralRepo;
  audit: AuditRepo;
  discovered: DiscoveredRepo;
  commands: CommandRepo;
  alerts: AlertRepo;
  settings: SettingsRepo;
  tariffs: TariffRepo;
  invoices: InvoiceRepo;
  schedules: ScheduleRepo;
  reboots: RebootScheduleRepo;
  rules: AutoRuleRepo;
  push: PushRepo;
  updates: UpdateRepo;
  approvals: ApprovalRepo;
}

/** `credentials`: only for the hosted demo, which signs in to AWS through Vercel (see src/demo). */
export function createStores(config: Pick<Config, 'ddbEndpoint' | 'region' | 'tablePrefix' | 'rawRetentionDays'> & Partial<Pick<Config, 'postgres' | 'messageLogDays'>>, credentials?: Parameters<typeof createDb>[1]): Stores {
  const db = createDb(config, credentials);
  const users = new UserRepo(db);
  return {
    db,
    sites: new SiteRepo(db),
    devices: new DeviceRepo(db),
    telemetry: new TelemetryRepo(db, config.rawRetentionDays),
    summaries: new SummaryRepo(db),
    users,
    ephemeral: new EphemeralRepo(db, config.messageLogDays),
    audit: new AuditRepo(db, (id) => users.get(id)),
    discovered: new DiscoveredRepo(db),
    commands: new CommandRepo(db),
    alerts: new AlertRepo(db),
    settings: new SettingsRepo(db),
    tariffs: new TariffRepo(db),
    invoices: new InvoiceRepo(db),
    schedules: new ScheduleRepo(db),
    reboots: new RebootScheduleRepo(db),
    rules: new AutoRuleRepo(db),
    push: new PushRepo(db),
    updates: new UpdateRepo(db),
    approvals: new ApprovalRepo(db),
  };
}
