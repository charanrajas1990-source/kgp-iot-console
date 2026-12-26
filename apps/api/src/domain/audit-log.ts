import { can, istMonthKey, type AuditDto, type AuditPage } from '@kgp/shared';
import type { AuditEntry } from '../store/audit.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ForbiddenError } from './errors.ts';

export interface AuditFilters {
  month?: string;
  action?: string;
  result?: 'ok' | 'denied' | 'failed';
  user?: string;
  device?: string;
  q?: string;
}

function toDto(e: AuditEntry): AuditDto {
  const { ip: _ip, ...rest } = e;
  return rest;
}

export async function queryAudit(deps: DomainDeps, actor: AuthedUser, f: AuditFilters): Promise<{ month: string; entries: AuditDto[]; truncated: boolean; actions: string[] }> {
  if (!can(actor, 'viewAudit')) throw new ForbiddenError('Only an Admin can see the audit log.');
  const month = f.month ?? istMonthKey(deps.clock());
  const { entries, truncated } = await deps.stores.audit.month(month);
  const has = (v: string | undefined, needle: string | undefined) => !needle || (v ?? '').toLowerCase().includes(needle.toLowerCase());
  const out = entries
    .filter((e) => !f.action || e.action === f.action)
    .filter((e) => !f.result || e.result === f.result)
    .filter((e) => has(e.userName, f.user))
    .filter((e) => has(e.deviceName, f.device))
    .filter((e) => !f.q || [e.action, e.detail, e.reason, e.userName, e.deviceName].some((v) => has(v, f.q)))
    .map(toDto);
  return { month, entries: out, truncated, actions: [...new Set(entries.map((e) => e.action))].sort() };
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
  const head = ['Time (IST)', 'Time (UTC)', 'User', 'Device', 'Action', 'Reason', 'Result', 'Detail'];
  const rows = entries.map((e) => [ist.format(new Date(e.at)), e.at, e.userName, e.deviceName, e.action, e.reason, e.result, e.detail].map(csvCell).join(','));
  return `﻿${[head.map(csvCell).join(','), ...rows].join('\r\n')}\r\n`;
}
