/** Settings of the console (scope 10). Admins only; every change goes to the audit log. */
import { randomBytes } from 'node:crypto';
import { DEFAULT_RETENTION, OFFLINE_MULTIPLIER, type OrgDto, type RetentionPlan, type Role, type SettingsDto, type SettingsInput } from '@kgp/shared';
import type { Config } from '../config.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import { emailProblem, type Notifier } from '../notify/notifier.ts';
import type { Settings } from '../store/alerts.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { InputError } from './errors.ts';

export interface SettingsDeps { stores: Stores; clock: () => Date; config: Config; notifier: Notifier; publisher: CommandPublisher }

const rid = () => randomBytes(9).toString('base64url');
export const ORG_NAME = 'KGP Inovation';
export const ALERT_ROLES: Role[] = ['Admin', 'Vendor', 'Operator'];

export const orgOf = (s: Settings): OrgDto => ({ name: s.organisation?.name || ORG_NAME, timeZone: s.organisation?.timeZone || 'Asia/Kolkata', ...(s.logoAt ? { logo: `/api/org/logo?v=${encodeURIComponent(s.logoAt)}` } : {}) });
export const retentionOf = (s: Settings, config: Pick<Config, 'rawRetentionDays'>): RetentionPlan => ({ ...DEFAULT_RETENTION, readingsDays: config.rawRetentionDays, ...(s.retention ?? {}) });
export const brokerOf = (s: Settings, config: Pick<Config, 'starter'>) => s.broker ?? { host: config.starter.mqttHost, port: config.starter.mqttPort };

export async function settingsDto(deps: SettingsDeps): Promise<SettingsDto> {
  const s = await deps.stores.settings.get();
  const problem = emailProblem(deps.config, deps.notifier.email);
  const last = (await deps.stores.ephemeral.recentMessages(deps.clock(), 10, 1))[0]?.at;
  return {
    alertEmails: s.alertEmails,
    alertRoles: s.alertRoles ?? ALERT_ROLES,
    requireTwoStep: Boolean(s.requireTwoStep),
    organisation: orgOf(s),
    retention: retentionOf(s, deps.config),
    broker: {
      ...brokerOf(s, deps.config), placeholder: brokerOf(s, deps.config).host === 'YOUR-BROKER-HOST',
      connection: deps.config.demo ? 'simulated' : deps.publisher.connected === undefined ? 'managed' : deps.publisher.connected() ? 'connected' : 'disconnected',
      ...(last ? { lastMessageAt: last } : {}),
    },
    pushReady: Boolean(deps.notifier.push),
    email: { transport: deps.config.email.transport, from: deps.config.email.from, configured: deps.notifier.email.configured, ...(problem ? { problem } : {}) },
    commandTimeoutSec: deps.config.commands.timeoutSec,
    offlineAfter: `After ${OFFLINE_MULTIPLIER} missed reports (3 × the device’s reporting interval)`,
    seller: { name: s.seller?.name || ORG_NAME, address: s.seller?.address ?? '', phone: s.seller?.phone ?? '', email: s.seller?.email ?? '' },
    ...(s.updatedAt ? { updatedAt: s.updatedAt, updatedByName: s.updatedByName ?? '' } : {}),
  };
}

const HOST = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$/;
const LIMITS: Record<keyof RetentionPlan, [number, number, string]> = {
  readingsDays: [7, 1095, 'Detailed readings: 7 to 1,095 days.'],
  summariesMonths: [12, 120, 'Summaries: 12 to 120 months. Bills and reports need them.'],
  alertsMonths: [3, 120, 'Alerts: 3 to 120 months.'],
  messagesMonths: [1, 60, 'Device messages: 1 to 60 months.'],
};

export async function saveSettings(deps: SettingsDeps, user: User, input: SettingsInput): Promise<void> {
  const prev = await deps.stores.settings.get();
  const errors: string[] = [];
  const changes: string[] = [];
  const next: Settings = { ...prev };
  if (input.alertEmails !== undefined && input.alertEmails !== prev.alertEmails) { next.alertEmails = input.alertEmails; changes.push(`Alert emails ${input.alertEmails ? 'on' : 'off'}`); }
  if (input.requireTwoStep !== undefined && input.requireTwoStep !== Boolean(prev.requireTwoStep)) {
    // Otherwise the Admin would lock themselves out of this page the moment they save.
    if (input.requireTwoStep && !user.totpSecret) errors.push('Set up your own second step in My profile first, then make it compulsory for everyone.');
    next.requireTwoStep = input.requireTwoStep;
    changes.push(`Second step ${input.requireTwoStep ? 'compulsory for everyone' : 'optional'}`);
  }
  if (input.alertRoles) {
    const roles = ALERT_ROLES.filter((r) => input.alertRoles!.includes(r));
    if (!roles.length) errors.push('Choose at least one role that receives alerts.');
    if (roles.join() !== (prev.alertRoles ?? ALERT_ROLES).join()) { next.alertRoles = roles; changes.push(`Alerts go to ${roles.join(', ')}`); }
  }
  if (input.seller) {
    const seller = { name: input.seller.name.trim(), address: input.seller.address.trim(), phone: input.seller.phone.trim(), email: input.seller.email.trim() };
    if (JSON.stringify(prev.seller ?? null) !== JSON.stringify(seller)) { next.seller = seller; changes.push('Invoice details changed'); }
  }
  if (input.organisation) {
    const name = input.organisation.name.trim();
    if (!name || name.length > 60 || /[\u0000-\u001f\u007f<>]/.test(name)) errors.push('Enter the organisation name, up to 60 characters, without < or >.');
    if (!Intl.supportedValuesOf('timeZone').includes(input.organisation.timeZone) && input.organisation.timeZone !== 'Asia/Kolkata') errors.push('Choose a time zone from the list.');
    const was = orgOf(prev);
    if (was.name !== name) changes.push(`Organisation name ${was.name} → ${name}`);
    if (was.timeZone !== input.organisation.timeZone) changes.push(`Time zone ${was.timeZone} → ${input.organisation.timeZone}`);
    next.organisation = { name, timeZone: input.organisation.timeZone };
  }
  if (input.retention) {
    const was = retentionOf(prev, deps.config);
    for (const k of Object.keys(LIMITS) as (keyof RetentionPlan)[]) {
      const [min, max, text] = LIMITS[k];
      const v = input.retention[k];
      if (!Number.isInteger(v) || v < min || v > max) errors.push(text);
      else if (v !== was[k]) changes.push(`${text.split(':')[0]} kept ${was[k]} → ${v} ${k === 'readingsDays' ? 'days' : 'months'}`);
    }
    next.retention = { ...was, ...input.retention };
  }
  if (input.broker) {
    const host = input.broker.host.trim();
    if (!HOST.test(host)) errors.push('Enter the broker address as a name or IP address, without mqtt:// and without a port.');
    if (!Number.isInteger(input.broker.port) || input.broker.port < 1 || input.broker.port > 65535) errors.push('The port must be a number from 1 to 65535.');
    const was = brokerOf(prev, deps.config);
    if (was.host !== host || was.port !== input.broker.port) changes.push(`Broker address ${was.host}:${was.port} → ${host}:${input.broker.port}`);
    next.broker = { host, port: input.broker.port };
  }
  if (errors.length) throw new InputError(errors);
  if (!changes.length) return;
  const now = deps.clock().toISOString();
  await deps.stores.settings.put({ ...next, updatedAt: now, updatedByName: user.name });
  await deps.stores.audit.append({ id: `set_${rid()}`, at: now, userId: user.id, userName: user.name, action: 'Settings changed', result: 'ok', detail: changes.join('; ').slice(0, 500) });
}

/** What the bytes really are; the browser's word for it is not trusted. */
export function imageType(b: Buffer): string | null {
  if (b.length > 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.length > 24 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 24 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
export const LOGO_MAX_BYTES = 200 * 1024;

export async function saveLogo(deps: Pick<SettingsDeps, 'stores' | 'clock'>, user: User, base64: string | null): Promise<void> {
  const now = deps.clock().toISOString();
  const { logoAt: _l, ...prev } = await deps.stores.settings.get();
  if (base64 !== null) {
    const bytes = Buffer.from(base64, 'base64');
    if (bytes.length > LOGO_MAX_BYTES) throw new InputError(['The logo must be 200 KB or smaller.']);
    const type = imageType(bytes);
    if (!type) throw new InputError(['Choose a PNG, JPEG or WebP picture.']);
    await deps.stores.settings.putLogo({ type, data: bytes.toString('base64') });
  } else await deps.stores.settings.deleteLogo();
  await deps.stores.settings.put({ ...prev, ...(base64 !== null ? { logoAt: now } : {}), updatedAt: now, updatedByName: user.name });
  await deps.stores.audit.append({ id: `set_${rid()}`, at: now, userId: user.id, userName: user.name, action: 'Settings changed', result: 'ok', detail: base64 !== null ? 'Logo changed' : 'Logo removed' });
}
