import { can, istDayKey, istMonthKey, nextMonthKey, sameVendor, seesEverything, type AuditDto, type AuditPage } from '@kgp/shared';
import type { AuditEntry } from '../store/audit.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ForbiddenError, InputError } from './errors.ts';
import { visibleDeviceIds } from './fleet.ts';

export interface AuditFilters {
  month?: string;
  /** India dates, both included; they take the place of the month. */
  from?: string;
  to?: string;
  action?: string;
  result?: 'ok' | 'denied' | 'failed';
  user?: string;
  device?: string;
  q?: string;
}

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
/** The months to read, and the exact limits, for a month or a range of days. */
function period(f: AuditFilters, now: Date): { months: string[]; from: string; to: string; label: string } {
  if (!f.from && !f.to) { const m = f.month ?? istMonthKey(now); return { months: [m], from: '', to: '~', label: m }; }
  const to = f.to ?? istDayKey(now); const from = f.from ?? to;
  const real = (d: string) => DAY.test(d) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d); // no 31 February
  if (!real(from) || !real(to)) throw new InputError(['Choose valid dates.']);
  if (from > to) throw new InputError(['The first day must not be after the last day.']);
  const months: string[] = [];
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonthKey(m)) { months.push(m); if (months.length > 13) throw new InputError(['Choose at most one year at a time.']); }
  const start = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 330 * 60_000).toISOString();
  return { months: months.reverse(), from: start(from), to: new Date(Date.parse(start(to)) + 86_400_000).toISOString(), label: from === to ? from : `${from} to ${to}` };
}

export async function queryAudit(deps: DomainDeps, actor: AuthedUser, f: AuditFilters): Promise<{ month: string; entries: AuditDto[]; truncated: boolean; actions: string[] }> {
  if (!can(actor, 'viewAudit')) throw new ForbiddenError('Your role cannot see the audit log.');
  const p = period(f, deps.clock());
  const read: { entries: AuditEntry[]; truncated: boolean }[] = [];
  for (const m of p.months) read.push(await deps.stores.audit.month(m));
  const all = read.flatMap((r) => r.entries).filter((e) => e.at >= p.from && e.at < p.to);
  const truncated = read.some((r) => r.truncated);
  const mine = await auditScope(deps, actor);
  const entries = all.filter(mine);
  const has = (v: string | undefined, needle: string | undefined) => !needle || (v ?? '').toLowerCase().includes(needle.toLowerCase());
  const entriesOut = entries
    .filter((e) => !f.action || e.action === f.action)
    .filter((e) => !f.result || e.result === f.result)
    .filter((e) => has(e.userName, f.user))
    .filter((e) => has(e.deviceName, f.device))
    .filter((e) => !f.q || [e.action, e.detail, e.reason, e.userName, e.deviceName].some((v) => has(v, f.q)))
    .map((e): AuditDto => e);
  return { month: p.label, entries: entriesOut, truncated, actions: [...new Set(entries.map((e) => e.action))].sort() };
}

/**
 * Which entries this person may read (scope section 6.1): an Admin all of them; a Vendor the actions
 * of its company's users and anything about its company's devices; an Operator only their own actions.
 */
export async function auditScope(deps: DomainDeps, actor: AuthedUser): Promise<(e: AuditEntry) => boolean> {
  if (seesEverything(actor)) return () => true;
  if (actor.role === 'Vendor') {
    const [ids, users] = await Promise.all([visibleDeviceIds(deps.stores, actor), deps.stores.users.list()]);
    const team = new Set(users.filter((u) => u.id === actor.id || sameVendor(u.vendor, actor.vendor)).map((u) => u.id));
    return (e) => (e.userId !== undefined && team.has(e.userId)) || (e.deviceId !== undefined && ids !== '*' && ids.has(e.deviceId));
  }
  return (e) => e.userId === actor.id;
}

export async function auditPage(deps: DomainDeps, actor: AuthedUser, f: AuditFilters, page: number, pageSize: number): Promise<AuditPage & { actions: string[] }> {
  const r = await queryAudit(deps, actor, f);
  return {
    month: r.month, total: r.entries.length, page, pageSize, truncated: r.truncated,
    entries: r.entries.slice((page - 1) * pageSize, page * pageSize), actions: r.actions,
  };
}

/** A cell for CSV: quoted, and protected against spreadsheet formula injection. */
export function csvCell(v: unknown): string {
  let s = v === undefined || v === null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

export function auditCsv(entries: AuditDto[]): string {
  const ist = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const head = ['Time (IST)', 'Time (UTC)', 'User', 'Role', 'Address', 'Device', 'Action', 'Reason', 'Result', 'Detail'];
  const rows = entries.map((e) => [ist.format(new Date(e.at)), e.at, e.userName, e.role, e.ip, e.deviceName, e.action, e.reason, e.result, e.detail].map(csvCell).join(','));
  return `﻿${[head.map(csvCell).join(','), ...rows].join('\r\n')}\r\n`;
}
