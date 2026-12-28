import type { IntervalPlan, ScheduleShape, ScheduleTarget } from './schedule.ts';
/** Shapes the API returns, shared by the web app. */
import type { Connectivity } from './online.ts';
import type { Role } from './roles.ts';
import type { FeatureKey } from './features.ts';

export interface Me {
  id: string;
  name: string;
  email: string;
  role: Role;
  siteIds: string[] | '*';
  deviceIds?: string[];
  vendor?: string;
  phone?: string;
  mustChangePassword: boolean;
  /** The authenticator-app second step is set up for this person. */
  twoStep: boolean;
  /** An Admin made the second step compulsory and this person has not set it up yet. */
  mustSetUpTwoStep: boolean;
  csrfToken: string;
  features: Record<FeatureKey, boolean>;
  environment: 'local' | 'test' | 'production' | 'demo';
  simulated: boolean;
  org: OrgDto;
  /** Important actions wait for a second person (scope 8). Off only on a laptop, for tests. */
  approvals: boolean;
  /** The server's public key for phone notifications; missing when they are not available. */
  pushKey?: string;
}

/** Organisation settings everyone sees (scope SET-01). */
export interface OrgDto { name: string; timeZone: string; logo?: string }

/** How long records are kept (scope SET-07). Commands, approvals, update jobs and the audit log are kept for good. */
export interface RetentionPlan { readingsDays: number; summariesMonths: number; alertsMonths: number; messagesMonths: number }
export const DEFAULT_RETENTION: RetentionPlan = { readingsDays: 90, summariesMonths: 36, alertsMonths: 24, messagesMonths: 12 };

export interface SettingsInput {
  alertEmails?: boolean;
  alertRoles?: Role[];
  requireTwoStep?: boolean;
  seller?: SellerDetails;
  organisation?: { name: string; timeZone: string };
  retention?: RetentionPlan;
  broker?: { host: string; port: number };
}

export interface SiteDto {
  id: string;
  name: string;
  order: number;
  /** Who the site's energy bill is addressed to (open question 21). Defaults to the site name. */
  billingName?: string;
  billingAddress?: string;
  /** Map position of the location (DEV-24). */
  lat?: number;
  lng?: number;
}

export interface FleetDevice {
  id: string;
  slug: string;
  name: string;
  typeKey: string;
  siteId: string;
  siteName: string;
  network: 'WiFi' | 'LTE';
  vendor?: string;
  expectedIntervalSec: number;
  connectivity: Connectivity;
  lastSeenAt?: string;
  values: Record<string, number | string>;
  /** Readings outside the device's current alert limit, judged only while it reports. */
  outOfRange: { metric: string; direction: 'low' | 'high' }[];
  /** The limit in force for this device (reference default, or as changed by an Admin). */
  limit?: { metric: string; low?: number; high?: number };
  simulated: boolean;
  /** Current mode for devices that can be controlled (DEV-14). */
  mode?: DeviceMode;
  modeAt?: string;
  /** What the device last said about itself. */
  info?: DeviceInfo;
  /** Map position: from the device's own GPS, else chosen by an Admin, else its location's. */
  lat?: number;
  lng?: number;
  place?: 'gps' | 'chosen' | 'site';
  /** When the GPS position arrived, and what the Admin had chosen, if both are there. */
  gpsAt?: string;
  chosen?: { lat: number; lng: number };
  /** When its photo was last set; see photoPath. */
  photoAt?: string;
  createdAt?: string;
  /** The schedule it follows in Auto, e.g. "ON 6:00 PM, OFF 6:00 AM" (scope 1.8). */
  scheduleText?: string;
  /** Live and idle reporting speeds (scope 1.9). */
  plan?: IntervalPlan;
  /** Live view: reporting faster until then. */
  liveViewUntil?: string;
  /** An open alert that the readings themselves do not show: a failed command or update, or a rule (scope 3.1). */
  alert?: { id: string; kind: 'command' | 'update' | 'rule'; text: string };
}

export type DeviceMode = 'auto' | 'on' | 'off';

/** Sent by the device with its readings, under "info" (firmware version, SIM operator, signal). */
export interface DeviceInfo {
  firmware?: string;
  /** A newer version for this type is in the firmware library (scope OTA-10). */
  updateTo?: string;
  /** The newest version in the library for this type, and where an update that runs now has got to (scope 1.5). */
  latest?: string;
  updateStage?: 'queued' | 'starting' | 'downloading' | 'installing';
  /** How much of the file the device has reported as downloaded, in percent. */
  updateProgress?: number;
  simOperator?: string;
  /** Signal strength in dBm. */
  signal?: number;
}

export interface FleetResponse {
  devices: FleetDevice[];
  total: number;
  counts: { online: number; offline: number; never: number; attention: number; wifi: number; lte: number };
  sites: SiteDto[];
  page: number;
  pageSize: number;
  generatedAt: string;
}

export interface ReadingPoint {
  t: string;
  v: number | null;
  min?: number;
  max?: number;
}

export interface ReadingsResponse {
  deviceId: string;
  metric: string;
  resolution: 'raw' | 'hour' | 'day';
  from: string;
  to: string;
  points: ReadingPoint[];
}

export type LiveEvent =
  | { type: 'readings'; items: { deviceId: string; at: string; values: Record<string, number | string> }[] }
  | { type: 'connectivity'; items: { deviceId: string; connectivity: Connectivity; lastSeenAt?: string }[] }
  | { type: 'hello'; serverTime: string }
  | { type: 'command'; command: CommandDto }
  | { type: 'alert'; alert: AlertDto };

// ---------- Phase 2: devices, sites, users, audit, discovered, messages ----------

export type CommandMode = 'legacy' | 'json';

/** A device as the management screens see it (no live values). */
export interface DeviceAdmin {
  id: string;
  slug: string;
  name: string;
  typeKey: string;
  siteId: string;
  siteName: string;
  network: 'WiFi' | 'LTE';
  vendor?: string;
  expectedIntervalSec: number;
  commandMode: CommandMode;
  capabilities: { reboot: boolean; ota?: boolean };
  simulated: boolean;
  createdAt: string;
  archivedAt?: string;
  lastSeenAt?: string;
  lat?: number;
  lng?: number;
  photoAt?: string;
  /** Set when the device sends its own GPS position. */
  gpsAt?: string;
  mode?: DeviceMode;
  info?: DeviceInfo;
  idleIntervalSec?: number;
  liveFrom?: string;
  liveTo?: string;
  /** True when the device never sent data and never had a command, so it may be deleted (DEV-07). */
  deletable: boolean;
}

/** Password and reason, asked before adding, deleting or importing devices. */
export interface Confirmation {
  password: string;
  reason: string;
}

/** What the add and edit forms send. `slug` is fixed once the device exists. */
export interface DeviceInput {
  name: string;
  slug?: string;
  typeKey: string;
  siteId: string;
  network: 'WiFi' | 'LTE';
  vendor?: string;
  expectedIntervalSec: number;
  commandMode: CommandMode;
  capabilities: { reboot: boolean; ota?: boolean };
  /** null clears the position. */
  lat?: number | null;
  lng?: number | null;
  /** Idle speed and the live window; null clears them (always the live speed). */
  idleIntervalSec?: number | null;
  liveFrom?: string | null;
  liveTo?: string | null;
  /** Needed when adding a device. */
  confirm?: Confirmation;
}

/** One row of the JSON import and export file. Sites are named, not referred to by id. */
export interface DeviceFileRow {
  name: string;
  slug?: string;
  type: string;
  site: string;
  network: 'WiFi' | 'LTE';
  vendor?: string;
  intervalSeconds?: number;
  commandMode?: CommandMode;
  canReboot?: boolean;
  latitude?: number;
  longitude?: number;
}

export interface DeviceFile {
  format: 'kgp-console-devices';
  version: 1;
  exportedAt?: string;
  devices: DeviceFileRow[];
}

export interface ImportRowResult {
  row: number;
  name: string;
  slug: string;
  status: 'ok' | 'error' | 'created' | 'failed';
  errors: string[];
}

export interface ImportResult {
  dryRun: boolean;
  total: number;
  valid: number;
  created: number;
  rows: ImportRowResult[];
}

export interface SiteAdmin extends SiteDto {
  deviceCount: number;
  createdAt: string;
}

export interface UserDto {
  id: string;
  name: string;
  email: string;
  phone?: string;
  role: Role;
  siteIds: string[] | '*';
  /** Single devices assigned outside the user's locations. */
  deviceIds: string[];
  /** Vendor company, for Vendors and the Workers under them. */
  vendor?: string;
  mustChangePassword: boolean;
  disabled: boolean;
  createdAt: string;
  passwordChangedAt?: string;
  lastSignInAt?: string;
  /** The authenticator-app second step is set up. */
  twoStep: boolean;
  /** Receives alert emails for the devices they reach (not Viewers). */
  alertEmails: boolean;
}

export interface UserInput {
  name: string;
  email: string;
  phone?: string;
  role: Role;
  siteIds: string[] | '*';
  deviceIds?: string[];
  vendor?: string;
  alertEmails?: boolean;
  /** Needed when adding a person or changing a role. */
  confirm?: Confirmation;
}

/** What the "Add user" form may offer this person: an Admin any role; a Vendor only its own company. */
export interface UserFormOptions {
  roles: Role[];
  /** Fixed company for a Vendor's users; absent for an Admin, who types or picks one. */
  fixedVendor?: string;
  /** Known vendor companies (from devices and users), for the Admin's picker. */
  vendors: string[];
  sites: { id: string; name: string }[];
  devices: { id: string; name: string; siteName: string; vendor?: string }[];
}

/** Returned once when a user is created or a password is reset. It is never stored in plain text. */
export interface OneTimePassword {
  user: UserDto;
  oneTimePassword: string;
}

export interface AuditDto {
  id: string;
  at: string;
  userName?: string;
  userId?: string;
  deviceName?: string;
  deviceId?: string;
  action: string;
  reason?: string;
  result: 'ok' | 'denied' | 'failed';
  detail?: string;
  /** The user's role then, and the address the request came from (scope 5.2). Older entries may lack them. */
  role?: Role;
  ip?: string;
}

export interface AuditPage {
  month: string;
  entries: AuditDto[];
  total: number;
  page: number;
  pageSize: number;
  /** True when the month held more entries than one request reads; narrow the filters. */
  truncated: boolean;
}

export interface DiscoveredDto {
  slug: string;
  topic: string;
  firstSeenAt: string;
  lastSeenAt: string;
  messageCount: number;
  lastBody: string;
  status: 'new' | 'ignored';
  /** Best guess from the reading names in the last message; the Admin confirms it. */
  suggestedType?: string;
  suggestedName?: string;
}

export interface MessageDto {
  id: string;
  at: string;
  topic: string;
  body: string;
  result: 'accepted' | 'partial' | 'rejected' | 'duplicate' | 'discovered' | 'older';
  reason?: string;
  deviceId?: string;
  unknownFields?: string[];
  rejectedFields?: { key: string; reason: string }[];
}

// ---------- Phase 3: control, alerts, email ----------

/** schedule and interval are sent by the console itself (schedules, reporting speed, Live view). */
export type CommandAction = 'auto' | 'on' | 'off' | 'reboot' | 'schedule' | 'interval';

/**
 * Every status comes from the server. Only `confirmed` means the device answered that it acted.
 * - sending: saved, being published
 * - waiting: published, waiting for the device's reply
 * - confirmed: the device replied that it acted
 * - sent_unconfirmed: legacy firmware; published, but the device never replies
 * - no_reply: no reply before the deadline
 * - replied_late: a reply came after "No reply" was shown
 * - failed: could not be published, or the device replied that it did not act
 */
export type CommandStatus = 'sending' | 'waiting' | 'confirmed' | 'sent_unconfirmed' | 'no_reply' | 'replied_late' | 'failed';

export interface CommandDto {
  id: string;
  deviceId: string;
  deviceName: string;
  siteId: string;
  action: CommandAction;
  /** The label the person saw, for example "Valve OPEN". */
  actionLabel: string;
  mode: CommandMode;
  status: CommandStatus;
  reason: string;
  userName: string;
  createdAt: string;
  deadline: string;
  repliedAt?: string;
  detail?: string;
}

export interface ControlActionInfo {
  action: CommandAction;
  label: string;
  allowed: boolean;
  /** Why it is not allowed right now, in plain words. */
  why?: string;
}

/** What the device page needs to draw the control panel. Worked out by the server. */
export interface ControlInfo {
  deviceId: string;
  /** The person may control devices at this site. */
  mayControl: boolean;
  controllable: boolean;
  mode: CommandMode;
  strongWarning: boolean;
  actions: ControlActionInfo[];
  /** A command still waiting for the device; others are blocked until it ends. */
  pending?: CommandDto;
  recent: CommandDto[];
  /** Why nothing can be sent right now (offline, never reported). */
  blocked?: string;
  timeoutSec: number;
}

export interface SendCommandInput {
  action: CommandAction;
  password: string;
  reason: string;
  /** Required for devices with the stronger warning. */
  acceptWarning?: boolean;
}

export interface RebootManyInput {
  siteId?: string;
  confirmCount: number;
  password: string;
  reason: string;
}

export interface RebootManyResult {
  requested: number;
  batches: number;
}

/** `command`: a command failed or got no answer. `update`: a firmware update failed (scope ALT-04). */
export type AlertKind = 'limit' | 'offline' | 'rule' | 'command' | 'update';
export type EmailStatus = 'sent' | 'failed' | 'off' | 'no_recipients' | 'not_configured';

export interface AlertDto {
  id: string;
  kind: AlertKind;
  deviceId: string;
  deviceName: string;
  siteId: string;
  siteName: string;
  typeKey: string;
  metric?: string;
  direction?: 'low' | 'high';
  limit?: number;
  value?: number;
  lastValue?: number;
  /** For alerts raised by an automation rule. */
  message?: string;
  openedAt: string;
  resolvedAt?: string;
  ackAt?: string;
  ackByName?: string;
  ackNote?: string;
  email: EmailStatus;
  lifeSafety: boolean;
}

/** One alert and the earlier ones of the same device, newest first. */
export interface AlertDetailDto { alert: AlertDto; earlier: AlertDto[] }

export interface AlertsPage {
  alerts: AlertDto[];
  total: number;
  page: number;
  pageSize: number;
  counts: { active: number; unacknowledged: number };
}

export interface AlertRuleShape {
  limit?: { metric: string; low?: number; high?: number };
  /** Limit alerts on or off. */
  enabled: boolean;
  /** A reading must stay outside the limit this long before an alert opens. */
  delaySec: number;
  /** After an alert ends, no new one opens for this device for this long. */
  cooldownMin: number;
  email: boolean;
  offline: { enabled: boolean; email: boolean };
}

export interface TypeRuleDto extends AlertRuleShape {
  typeKey: string;
  /** True if an Admin changed it from the reference default. */
  changed: boolean;
  updatedAt?: string;
  updatedByName?: string;
}

export interface DeviceRuleDto extends AlertRuleShape {
  deviceId: string;
  deviceName: string;
  typeKey: string;
  siteName: string;
  updatedAt?: string;
  updatedByName?: string;
}

export interface SettingsDto {
  alertEmails: boolean;
  /** Roles that are told about alerts, each only for the devices they reach (scope ALT-07). */
  alertRoles: Role[];
  organisation: OrgDto;
  retention: RetentionPlan;
  /** The address new devices are given, and the console's own connection. `managed`: AWS IoT Core. */
  broker: { host: string; port: number; placeholder: boolean; connection: 'connected' | 'disconnected' | 'managed' | 'simulated'; lastMessageAt?: string };
  pushReady: boolean;
  /** Everyone must use the authenticator-app second step. */
  requireTwoStep: boolean;
  email: { transport: 'outbox' | 'ses' | 'off'; from: string; configured: boolean; problem?: string };
  commandTimeoutSec: number;
  offlineAfter: string;
  /** Printed at the top of every invoice. */
  seller: SellerDetails;
  updatedAt?: string;
  updatedByName?: string;
}

export interface OutboxEmail {
  id: string;
  at: string;
  to: string[];
  subject: string;
  text: string;
}

export interface AuthOptions {
  org: OrgDto;
  passwordResetByEmail: boolean;
}

// ---------------------------------------------------------------- Phase 5: billing, reports, analytics

export interface SellerDetails {
  name: string;
  address: string;
  phone: string;
  email: string;
}

export interface GstSettings {
  enabled: boolean;
  /** Basis points: 1800 = 18 %. */
  rateBp: number;
  gstin?: string;
  sac?: string;
}

/** A tariff version. Never edited: a change is a new version with a later start date. */
export interface TariffDto {
  id: string;
  /** yyyy-mm-dd (IST). The version in force on the 1st of a month applies to the whole month. */
  effectiveFrom: string;
  ratePaisePerKwh: number;
  fixedPaisePerDeviceMonth: number;
  gst: GstSettings;
  note?: string;
  createdAt: string;
  createdByName: string;
  /** True for the built-in default (₹7.50 per kWh, ₹25 per device per month), used until an Admin adds one. */
  builtIn?: boolean;
}

export interface TariffInput {
  effectiveFrom: string;
  ratePaisePerKwh: number;
  fixedPaisePerDeviceMonth: number;
  gst: GstSettings;
  note?: string;
}

export type BillingFlagCode = 'no_data' | 'meter_reset' | 'unclear_drop' | 'late_start' | 'early_end' | 'missing_days';

export interface BillingFlag { code: BillingFlagCode; text: string }

export interface LineDecision { kind: 'bill' | 'exclude'; note: string; byName: string; at: string }

export interface BillingLine {
  deviceId: string;
  deviceName: string;
  typeKey: string;
  role: 'consumption' | 'sessions';
  openingKwh?: number;
  openingAt?: string;
  closingKwh?: number;
  closingAt?: string;
  /** Measured usage. null when it cannot be measured (no data). */
  usageWh: number | null;
  flags: BillingFlag[];
  /** Facts that do not change the amount, such as days without readings between two good ones. */
  notes: string[];
  /** A person's decision on a flagged line. Needed before the invoice can be issued. */
  decision?: LineDecision;
  /** Whether this line counts in the totals: unflagged, or flagged and decided "bill". */
  included: boolean;
  energyPaise: number;
  fixedPaise: number;
  gstPaise: number;
  totalPaise: number;
}

/** Solar: reported, never billed. */
export interface GenerationLine {
  deviceId: string;
  deviceName: string;
  generatedWh: number | null;
  flags: BillingFlag[];
}

export interface BillingTotals { usageWh: number; energyPaise: number; fixedPaise: number; gstPaise: number; totalPaise: number }

export interface BillingPreview {
  siteId: string;
  siteName: string;
  month: string;
  /** The month has ended in IST. Invoices are made only for ended months. */
  monthComplete: boolean;
  tariff: TariffDto;
  lines: BillingLine[];
  generation: GenerationLine[];
  totals: BillingTotals;
  /** Flagged lines with no decision yet. */
  needsReview: number;
  /** The site's current (not void) invoice for the month, if any. */
  invoice?: InvoiceSummary;
}

export type InvoiceStatus = 'draft' | 'issued' | 'void';

export interface InvoiceSummary {
  id: string;
  number?: string;
  siteId: string;
  siteName: string;
  month: string;
  status: InvoiceStatus;
  totalPaise: number;
  needsReview: number;
  createdAt: string;
  issuedAt?: string;
}

export interface InvoiceDto extends InvoiceSummary {
  billTo: { name: string; address?: string };
  seller: SellerDetails;
  tariff: TariffDto;
  lines: BillingLine[];
  generation: GenerationLine[];
  totals: BillingTotals;
  computedAt: string;
  createdByName: string;
  issuedByName?: string;
  voidedAt?: string;
  voidedByName?: string;
  voidReason?: string;
}

export interface MonthlyReportRow {
  deviceId: string;
  deviceName: string;
  typeKey: string;
  siteId: string;
  siteName: string;
  network: 'WiFi' | 'LTE';
  messages: number;
  expected: number;
  /** messages / expected, 0–100, one decimal. */
  completenessPct: number;
  alerts: number;
  metric?: { key: string; min: number; avg: number; max: number };
  energy?: { role: 'consumption' | 'sessions' | 'generation'; usageWh: number | null; flags: BillingFlagCode[] };
}

export interface MonthlyReport { month: string; siteId?: string; rows: MonthlyReportRow[] }

export interface MixCounts { online: number; offline: number; never: number; WiFi: number; LTE: number; total: number }
/** How the visible fleet is connected right now, overall and per site. */
export interface FleetMix { all: MixCounts; bySite: (MixCounts & { siteId: string; siteName: string })[] }

/** One device over the last days: its main reading, how much of the time it was online, and its alerts (scope 3.3). */
export interface DeviceSummary {
  id: string; name: string; typeKey: string; siteName: string;
  metric: string; label: string; unit: string; decimals: number;
  avg: number | null; min: number | null; max: number | null;
  /** Percent; null when it never sent anything in this time. */
  uptime: number | null;
  alerts: number;
}
export interface DeviceComparison { days: number; devices: DeviceSummary[]; averageUptime: number | null }

/** Daily values (IST days), one series per line on a chart. null = no data that day. */
export interface DailySeries {
  days: string[];
  unit: string;
  series: { key: string; label: string; values: (number | null)[] }[];
}

/** One signed-in browser of the current person, for "My profile". */
export interface SessionDto {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  ip?: string;
  device?: string;
  current: boolean;
}

// ---------------------------------------------------------------- Scope 1.7–1.10: schedules, reboots, intervals, rules

export interface ScheduleInput extends ScheduleShape {
  confirm: Confirmation;
}

export interface ScheduleListDto {
  schedules: (ScheduleShape & { id: string; targetText: string; deviceCount: number; vendor?: string; updatedAt: string; updatedByName: string; todayText: string })[];
  mayEdit: boolean;
}

export interface CalendarDay {
  date: string;
  items: { scheduleId: string; name: string; text: string; exception?: string }[];
}

export interface ScheduledRebootDto {
  id: string;
  targetText: string;
  deviceId?: string;
  siteId?: string;
  typeKey?: string;
  at: string;
  reason: string;
  status: 'pending' | 'done' | 'cancelled';
  createdByName: string;
  createdAt: string;
  doneAt?: string;
  result?: string;
  cancelledByName?: string;
}

export interface ScheduledRebootInput {
  deviceId?: string;
  siteId?: string;
  typeKey?: string;
  at: string;
  confirm: Confirmation;
}

export interface TypeIntervalDto {
  typeKey: string;
  label: string;
  family: string;
  plan: IntervalPlan;
  /** True when an Admin changed it from the starting value. */
  changed: boolean;
  deviceCount: number;
}

export type RuleOpDto = '<' | '<=' | '>' | '>=' | '=' | '!=';
export type RuleAction =
  | { kind: 'command'; deviceId: string; command: 'on' | 'off'; /** Sends the opposite command after this many minutes. */ undoAfterMin?: number }
  | { kind: 'alert'; roles: Role[]; message: string };

export interface AutoRuleShape {
  name: string;
  enabled: boolean;
  deviceId: string;
  metric: string;
  op: RuleOpDto;
  value: number | string;
  forSec: number;
  action: RuleAction;
  cooldownSec: number;
}

export interface AutoRuleDto extends AutoRuleShape {
  id: string;
  deviceName: string;
  /** "Level (%) above 95 for 1 min" */
  conditionText: string;
  /** "Turn BOREWELL-MOTOR-01 OFF" */
  actionText: string;
  lastRunAt?: string;
  updatedAt: string;
  updatedByName: string;
}

export interface AutoRuleInput extends AutoRuleShape {
  confirm: Confirmation;
}

export interface RuleRunDto {
  at: string;
  value: number | string;
  result: 'ok' | 'skipped' | 'failed';
  detail: string;
}

export type { ScheduleTarget };
