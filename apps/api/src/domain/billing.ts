/**
 * Phase 5: tariffs, monthly billing per site, and invoices.
 * Money is whole paise, energy whole Wh, months are IST. Every function checks role and site.
 */
import { randomBytes } from 'node:crypto';
import {
  can, dayBefore, energyChargePaise, financialYear, getType, gstPaise, istDayKey, istMonthKey, istMonthStart, monthDayKeys, nextMonthKey,
  type BillingLine, type BillingPreview, type BillingTotals, type GenerationLine, type InvoiceDto, type InvoiceSummary, type LineDecision,
  type SellerDetails, type TariffDto, type TariffInput,
} from '@kgp/shared';
import { StaleError } from '../store/billing.ts';
import type { Device, Site } from '../store/devices.ts';
import type { MetricSummary } from '../store/telemetry.ts';
import type { AuthedUser } from './auth.ts';
import type { DomainDeps } from './devices.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError } from './errors.ts';
import { measure, type DaySummary } from './metering.ts';

const rid = () => randomBytes(9).toString('base64url');
const SAFE_TEXT = /^[^\u0000-\u001f\u007f<>]*$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export const DEFAULT_TARIFF: TariffDto = {
  id: 'default', effectiveFrom: '2000-01-01', ratePaisePerKwh: 750, fixedPaisePerDeviceMonth: 2500,
  gst: { enabled: false, rateBp: 1800 }, createdAt: '2000-01-01T00:00:00.000Z', createdByName: 'Built-in default', builtIn: true,
};

/** Runs `fn` over items with at most `n` at a time. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]!); }
  }));
  return out;
}

function audit(deps: DomainDeps, actor: AuthedUser, action: string, detail: string, result: 'ok' | 'failed' = 'ok') {
  return deps.stores.audit.append({ id: rid(), at: deps.clock().toISOString(), userId: actor.id, userName: actor.name, action, result, detail });
}

// ---------------------------------------------------------------- tariffs

export async function listTariffs(deps: DomainDeps): Promise<TariffDto[]> {
  const list = await deps.stores.tariffs.list();
  return list.length ? list : [DEFAULT_TARIFF];
}

/** The version in force on the 1st of the month applies to the whole month (open question 24). */
export function tariffFor(list: TariffDto[], month: string): TariffDto {
  const first = `${month}-01`;
  return [...list].filter((t) => t.effectiveFrom <= first).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1))[0] ?? DEFAULT_TARIFF;
}

export async function addTariff(deps: DomainDeps, actor: AuthedUser, input: TariffInput): Promise<TariffDto[]> {
  if (!can(actor, 'manageTariff')) throw new ForbiddenError('Only an Admin can change the tariff.');
  const e: string[] = [];
  if (!/^\d{4}-(0[1-9]|1[0-2])-01$/.test(input.effectiveFrom)) e.push('A tariff starts on the 1st of a month.');
  else if (input.effectiveFrom.slice(0, 7) < istMonthKey(deps.clock())) {
    e.push('Choose this month or a later one, so bills for past months do not change.');
  }
  if (!Number.isInteger(input.ratePaisePerKwh) || input.ratePaisePerKwh < 0 || input.ratePaisePerKwh > 100_000) e.push('Enter a rate from ₹0 to ₹1,000 per kWh.');
  if (!Number.isInteger(input.fixedPaisePerDeviceMonth) || input.fixedPaisePerDeviceMonth < 0 || input.fixedPaisePerDeviceMonth > 10_000_000) e.push('Enter a fixed charge from ₹0 to ₹1,00,000.');
  if (input.gst.enabled) {
    if (!Number.isInteger(input.gst.rateBp) || input.gst.rateBp <= 0 || input.gst.rateBp > 2800) e.push('Enter a GST rate above 0 % and at most 28 %.');
    if (!input.gst.gstin || !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(input.gst.gstin)) e.push('Enter a valid 15-character GSTIN.');
    if (input.gst.sac && !/^\d{4,8}$/.test(input.gst.sac)) e.push('The SAC or HSN code is 4 to 8 digits.');
  }
  if (input.note && (input.note.length > 200 || !SAFE_TEXT.test(input.note))) e.push('Keep the note to 200 characters, without < or >.');
  if (e.length) throw new InputError(e);
  const t: TariffDto = {
    id: `tar_${rid()}`, effectiveFrom: input.effectiveFrom, ratePaisePerKwh: input.ratePaisePerKwh, fixedPaisePerDeviceMonth: input.fixedPaisePerDeviceMonth,
    gst: input.gst.enabled ? { enabled: true, rateBp: input.gst.rateBp, gstin: input.gst.gstin!, ...(input.gst.sac ? { sac: input.gst.sac } : {}) } : { enabled: false, rateBp: input.gst.rateBp || 1800 },
    ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    createdAt: deps.clock().toISOString(), createdByName: actor.name,
  };
  if (!(await deps.stores.tariffs.add(t))) throw new InputError(['A tariff already starts on that date. Choose another month.']);
  const rupees = (p: number) => `₹${(p / 100).toFixed(2)}`;
  await audit(deps, actor, 'Tariff added', `From ${t.effectiveFrom}: ${rupees(t.ratePaisePerKwh)}/kWh, ${rupees(t.fixedPaisePerDeviceMonth)} per device per month, GST ${t.gst.enabled ? `${t.gst.rateBp / 100} %` : 'off'}`);
  return listTariffs(deps);
}

// ---------------------------------------------------------------- calculation

/** Whether a device existed in the month: created before it ended, not archived before it started. */
function activeIn(d: Device, month: string): boolean {
  const start = istMonthStart(month).toISOString();
  const end = istMonthStart(nextMonthKey(month)).toISOString();
  return d.createdAt < end && (!d.archivedAt || d.archivedAt >= start);
}

export function lastCountedDay(month: string, now: Date): string | null {
  const cur = istMonthKey(now);
  if (month > cur) return null;
  if (month < cur) return monthDayKeys(month).at(-1)!;
  return istDayKey(now);
}

async function readDays(deps: DomainDeps, deviceId: string, metric: string, month: string, through: string) {
  const prevDay = dayBefore(`${month}-01`);
  const items = await deps.stores.summaries.range('D', deviceId, prevDay, through);
  const by = new Map(items.map((i) => [i.bucket, i.metrics[metric] as MetricSummary | undefined]));
  const days: DaySummary[] = monthDayKeys(month).filter((d) => d <= through).map((day) => ({ day, s: by.get(day) }));
  return { prev: by.get(prevDay), days };
}

function price(line: Omit<BillingLine, 'included' | 'energyPaise' | 'fixedPaise' | 'gstPaise' | 'totalPaise'>, t: TariffDto): BillingLine {
  const needsDecision = line.flags.length > 0;
  const included = needsDecision ? line.decision?.kind === 'bill' : true;
  if (!included) return { ...line, included: false, energyPaise: 0, fixedPaise: 0, gstPaise: 0, totalPaise: 0 };
  const energyPaise = energyChargePaise(Math.max(0, line.usageWh ?? 0), t.ratePaisePerKwh);
  const fixedPaise = t.fixedPaisePerDeviceMonth;
  const g = t.gst.enabled ? gstPaise(energyPaise + fixedPaise, t.gst.rateBp) : 0;
  return { ...line, included: true, energyPaise, fixedPaise, gstPaise: g, totalPaise: energyPaise + fixedPaise + g };
}

export function totalsOf(lines: BillingLine[]): BillingTotals {
  return lines.filter((l) => l.included).reduce<BillingTotals>((t, l) => ({
    usageWh: t.usageWh + Math.max(0, l.usageWh ?? 0), energyPaise: t.energyPaise + l.energyPaise, fixedPaise: t.fixedPaise + l.fixedPaise,
    gstPaise: t.gstPaise + l.gstPaise, totalPaise: t.totalPaise + l.totalPaise,
  }), { usageWh: 0, energyPaise: 0, fixedPaise: 0, gstPaise: 0, totalPaise: 0 });
}

export const needsReviewCount = (lines: BillingLine[]) => lines.filter((l) => l.flags.length > 0 && !l.decision).length;

/** A decision stays only while the problems it was made about are the same. */
const flagKey = (l: Pick<BillingLine, 'flags' | 'usageWh'>) => `${l.flags.map((f) => f.code).sort().join(',')}|${l.usageWh}`;

async function compute(deps: DomainDeps, site: Site, month: string, decisions: Map<string, { key: string; d: LineDecision }>) {
  const now = deps.clock();
  const through = lastCountedDay(month, now);
  if (!through) throw new InputError(['That month has not started yet.']);
  const tariff = tariffFor(await listTariffs(deps), month);
  const devices = (await deps.stores.devices.listBySite(site.id)).map((d) => d.device).filter((d) => activeIn(d, month));
  const metered = devices
    .map((d) => ({ d, energy: getType(d.typeKey)?.energy }))
    .filter((x): x is { d: Device; energy: NonNullable<typeof x.energy> } => !!x.energy)
    .sort((a, b) => a.d.name.localeCompare(b.d.name));
  const measured = await mapLimit(metered, 8, async ({ d, energy }) => {
    const { prev, days } = await readDays(deps, d.id, energy.metric, month, through);
    return { d, energy, m: measure(energy.role, prev, days) };
  });
  const lines: BillingLine[] = [];
  const generation: GenerationLine[] = [];
  for (const { d, energy, m } of measured) {
    if (energy.role === 'generation') {
      generation.push({ deviceId: d.id, deviceName: d.name, generatedWh: m.usageWh, flags: m.flags });
      continue;
    }
    const base = {
      deviceId: d.id, deviceName: d.name, typeKey: d.typeKey, role: energy.role,
      ...(m.openingKwh !== undefined ? { openingKwh: m.openingKwh, openingAt: m.openingAt! } : {}),
      ...(m.closingKwh !== undefined ? { closingKwh: m.closingKwh, closingAt: m.closingAt! } : {}),
      usageWh: m.usageWh, flags: m.flags, notes: m.notes,
    };
    const kept = decisions.get(d.id);
    lines.push(price({ ...base, ...(kept && kept.key === flagKey(base) && base.flags.length ? { decision: kept.d } : {}) }, tariff));
  }
  return { tariff, lines, generation, totals: totalsOf(lines), monthComplete: month < istMonthKey(now), computedAt: now.toISOString() };
}

async function siteFor(deps: DomainDeps, actor: AuthedUser, siteId: string, action: 'view' | 'generateBills'): Promise<Site> {
  const site = await deps.stores.sites.get(siteId);
  if (!site || !can(actor, 'view', site.id)) throw new NotFoundError('This site does not exist or you cannot see it.');
  if (!can(actor, action, site.id)) throw new ForbiddenError('Your role cannot make bills. Ask an Admin or Operator.');
  return site;
}

const summary = (i: InvoiceDto): InvoiceSummary => ({
  id: i.id, ...(i.number ? { number: i.number } : {}), siteId: i.siteId, siteName: i.siteName, month: i.month, status: i.status,
  totalPaise: i.totals.totalPaise, needsReview: i.needsReview, createdAt: i.createdAt, ...(i.issuedAt ? { issuedAt: i.issuedAt } : {}),
});

function checkMonth(month: string) {
  if (!MONTH.test(month)) throw new InputError(['Choose a month.']);
}

export async function billingPreview(deps: DomainDeps, actor: AuthedUser, siteId: string, month: string): Promise<BillingPreview> {
  checkMonth(month);
  const site = await siteFor(deps, actor, siteId, 'view');
  const [c, invoices] = await Promise.all([compute(deps, site, month, new Map()), deps.stores.invoices.forMonth(month)]);
  const current = invoices.find((i) => i.siteId === site.id && i.status !== 'void');
  return {
    siteId: site.id, siteName: site.name, month, monthComplete: c.monthComplete, tariff: c.tariff, lines: c.lines, generation: c.generation,
    totals: c.totals, needsReview: needsReviewCount(c.lines), ...(current ? { invoice: summary(current) } : {}),
  };
}

// ---------------------------------------------------------------- invoices

async function seller(deps: DomainDeps): Promise<SellerDetails> {
  const s = (await deps.stores.settings.get()).seller;
  return { name: s?.name || 'KGP Inovation', address: s?.address ?? '', phone: s?.phone ?? '', email: s?.email ?? '' };
}

export async function listInvoices(deps: DomainDeps, actor: AuthedUser, month: string): Promise<InvoiceSummary[]> {
  checkMonth(month);
  return (await deps.stores.invoices.forMonth(month))
    .filter((i) => can(actor, 'view', i.siteId))
    .map(summary)
    .sort((a, b) => a.siteName.localeCompare(b.siteName) || (a.createdAt < b.createdAt ? 1 : -1));
}

export async function getInvoice(deps: DomainDeps, actor: AuthedUser, id: string): Promise<InvoiceDto> {
  const inv = await deps.stores.invoices.get(id);
  if (!inv || !can(actor, 'view', inv.siteId)) throw new NotFoundError('This invoice does not exist or you cannot see it.');
  return inv;
}

async function draftFor(deps: DomainDeps, actor: AuthedUser, id: string): Promise<InvoiceDto> {
  const inv = await getInvoice(deps, actor, id);
  if (!can(actor, 'generateBills', inv.siteId)) throw new ForbiddenError('Your role cannot make bills. Ask an Admin or Operator.');
  if (inv.status !== 'draft') throw new ConflictError(inv.status === 'issued' ? 'This invoice is issued and locked. It cannot be changed.' : 'This invoice is void.');
  return inv;
}

const stale = (err: unknown): never => {
  if (err instanceof StaleError) throw new ConflictError('Someone else changed this invoice at the same time. Reload it and check again.');
  throw err;
};

export async function createDraft(deps: DomainDeps, actor: AuthedUser, siteId: string, month: string): Promise<InvoiceDto> {
  checkMonth(month);
  const site = await siteFor(deps, actor, siteId, 'generateBills');
  if (month >= istMonthKey(deps.clock())) throw new InputError(['Invoices are made after the month ends. You can still look at the running totals.']);
  const c = await compute(deps, site, month, new Map());
  if (c.lines.length === 0) throw new InputError(['This site has no metered devices for that month, so there is nothing to bill.']);
  const inv: InvoiceDto = {
    id: `inv_${rid()}`, siteId: site.id, siteName: site.name, month, status: 'draft', totalPaise: c.totals.totalPaise, needsReview: needsReviewCount(c.lines),
    createdAt: c.computedAt, createdByName: actor.name, computedAt: c.computedAt,
    billTo: { name: site.billingName || site.name, ...(site.billingAddress ? { address: site.billingAddress } : {}) },
    seller: await seller(deps), tariff: c.tariff, lines: c.lines, generation: c.generation, totals: c.totals,
  };
  const r = await deps.stores.invoices.createDraft(inv).catch(stale);
  if (!r.ok) throw new ConflictError(`${site.name} already has an invoice for this month. Open it instead.`);
  await audit(deps, actor, 'Invoice draft made', `${site.name}, ${month}: ${c.lines.length} devices, ${inv.needsReview} to review`);
  return inv;
}

/** Recalculates a draft from the latest readings. Decisions stay where the problems are unchanged. */
export async function recalculate(deps: DomainDeps, actor: AuthedUser, id: string, expectedComputedAt: string): Promise<InvoiceDto> {
  const inv = await draftFor(deps, actor, id);
  if (inv.computedAt !== expectedComputedAt) throw new ConflictError('Someone else changed this invoice at the same time. Reload it and check again.');
  const site = await siteFor(deps, actor, inv.siteId, 'generateBills');
  const kept = new Map(inv.lines.filter((l) => l.decision).map((l) => [l.deviceId, { key: flagKey(l), d: l.decision! }]));
  const c = await compute(deps, site, inv.month, kept);
  const next: InvoiceDto = {
    ...inv, siteName: site.name, billTo: { name: site.billingName || site.name, ...(site.billingAddress ? { address: site.billingAddress } : {}) },
    seller: await seller(deps), tariff: c.tariff, lines: c.lines, generation: c.generation, totals: c.totals,
    totalPaise: c.totals.totalPaise, needsReview: needsReviewCount(c.lines), computedAt: c.computedAt,
  };
  await deps.stores.invoices.saveDraft(next, expectedComputedAt).catch(stale);
  await audit(deps, actor, 'Invoice recalculated', `${site.name}, ${inv.month}`);
  return next;
}

export async function decideLine(
  deps: DomainDeps, actor: AuthedUser, id: string, expectedComputedAt: string, deviceId: string, kind: 'bill' | 'exclude' | 'undo', note: string,
): Promise<InvoiceDto> {
  const inv = await draftFor(deps, actor, id);
  if (inv.computedAt !== expectedComputedAt) throw new ConflictError('Someone else changed this invoice at the same time. Reload it and check again.');
  const idx = inv.lines.findIndex((l) => l.deviceId === deviceId);
  const line = inv.lines[idx];
  if (!line) throw new NotFoundError('That device is not on this invoice.');
  if (line.flags.length === 0) throw new InputError(['This line has no problems to review.']);
  const n = note.trim();
  if (kind !== 'undo' && (n.length < 3 || n.length > 300 || !SAFE_TEXT.test(n))) throw new InputError(['Write a short note (3 to 300 characters) saying why, without < or >.']);
  const { decision: _old, ...rest } = line;
  const decided = kind === 'undo' ? rest : { ...rest, decision: { kind, note: n, byName: actor.name, at: deps.clock().toISOString() } };
  const lines = [...inv.lines];
  lines[idx] = price(decided, inv.tariff);
  const totals = totalsOf(lines);
  const next: InvoiceDto = { ...inv, lines, totals, totalPaise: totals.totalPaise, needsReview: needsReviewCount(lines), computedAt: deps.clock().toISOString() };
  if (next.computedAt === expectedComputedAt) next.computedAt = new Date(deps.clock().getTime() + 1).toISOString();
  await deps.stores.invoices.saveDraft(next, expectedComputedAt).catch(stale);
  await audit(deps, actor, 'Invoice line reviewed', `${inv.siteName}, ${inv.month}, ${line.deviceName}: ${kind === 'undo' ? 'decision removed' : `${kind === 'bill' ? 'bill' : 'leave out'} (${n})`}`);
  return next;
}

export async function deleteDraft(deps: DomainDeps, actor: AuthedUser, id: string): Promise<void> {
  const inv = await draftFor(deps, actor, id);
  await deps.stores.invoices.deleteDraft(inv).catch(stale);
  await audit(deps, actor, 'Invoice draft deleted', `${inv.siteName}, ${inv.month}`);
}

export const invoiceNumber = (format: string, fy: string, seq: number) =>
  format.replace('{fy}', fy).replace('{seq}', String(seq).padStart(4, '0'));

/**
 * Issues a draft: checks it again against the latest readings first, so what is locked is what the
 * person saw and what the data says. Then it gets the next running number and never changes again.
 */
export async function issueInvoice(deps: DomainDeps & { invoiceNumberFormat: string }, actor: AuthedUser, id: string, expectedComputedAt: string): Promise<InvoiceDto> {
  const inv = await draftFor(deps, actor, id);
  if (inv.computedAt !== expectedComputedAt) throw new ConflictError('Someone else changed this invoice at the same time. Reload it and check again.');
  const e: string[] = [];
  if (inv.needsReview > 0) e.push(`Review the ${inv.needsReview === 1 ? 'flagged line' : `${inv.needsReview} flagged lines`} first: bill or leave out each one, with a note.`);
  if (!inv.lines.some((l) => l.included)) e.push('Every line is left out, so there is nothing to bill.');
  const sel = await seller(deps);
  if (!sel.address.trim()) e.push('Add KGP Inovation’s address in Settings → Invoice details first. It is printed on every invoice.');
  if (e.length) throw new InputError(e);
  const site = await siteFor(deps, actor, inv.siteId, 'generateBills');
  const kept = new Map(inv.lines.filter((l) => l.decision).map((l) => [l.deviceId, { key: flagKey(l), d: l.decision! }]));
  const fresh = await compute(deps, site, inv.month, kept);
  const same = fresh.lines.length === inv.lines.length && fresh.totals.totalPaise === inv.totals.totalPaise
    && fresh.lines.every((l, i) => l.deviceId === inv.lines[i]!.deviceId && l.usageWh === inv.lines[i]!.usageWh && l.totalPaise === inv.lines[i]!.totalPaise)
    && fresh.tariff.id === inv.tariff.id;
  if (!same) throw new ConflictError('Readings or the tariff changed since this draft was calculated. Recalculate, check it again, then issue.');
  const now = deps.clock();
  const fy = financialYear(now);
  const issued = await deps.stores.invoices
    .issue({ ...inv, seller: sel }, fy, (seq) => invoiceNumber(deps.invoiceNumberFormat, fy, seq), now.toISOString(), actor.name)
    .catch(stale);
  await audit(deps, actor, 'Invoice issued', `${issued.number}: ${inv.siteName}, ${inv.month}, total ₹${(inv.totals.totalPaise / 100).toFixed(2)}`);
  return issued;
}

export async function voidInvoice(deps: DomainDeps, actor: AuthedUser, id: string, reason: string): Promise<InvoiceDto> {
  if (!can(actor, 'manageTariff')) throw new ForbiddenError('Only an Admin can void an invoice.');
  const inv = await getInvoice(deps, actor, id);
  if (inv.status !== 'issued') throw new ConflictError(inv.status === 'draft' ? 'This is a draft. Delete it instead.' : 'This invoice is already void.');
  const r = reason.trim();
  if (r.length < 5 || r.length > 300 || !SAFE_TEXT.test(r)) throw new InputError(['Write the reason (5 to 300 characters, without < or >). It is printed on the void invoice.']);
  const v = await deps.stores.invoices.void(inv, deps.clock().toISOString(), actor.name, r).catch(stale);
  await audit(deps, actor, 'Invoice voided', `${inv.number}: ${r}`);
  return v;
}
