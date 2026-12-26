import { formatKwh, formatRupees, istMonthKey, monthLabel, prevMonthKey, type BillingLine, type InvoiceStatus, type TariffDto } from '@kgp/shared';
import { t } from '../lib/strings.ts';

/** The current month and the 23 before it, newest first. */
export function monthOptions(now = new Date()): string[] {
  const out = [istMonthKey(now)];
  while (out.length < 24) out.push(prevMonthKey(out.at(-1)!));
  return out;
}

export function MonthSelect({ id, value, onChange }: { id: string; value: string; onChange: (m: string) => void }) {
  return (
    <div className="field" style={{ minWidth: 180 }}>
      <label htmlFor={id}>{t('month')}</label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        {monthOptions().map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
      </select>
    </div>
  );
}

export function SiteSelect({ id, value, sites, onChange, all }: { id: string; value: string; sites: { id: string; name: string }[]; onChange: (s: string) => void; all?: boolean }) {
  return (
    <div className="field" style={{ minWidth: 200 }}>
      <label htmlFor={id}>{t('site')}</label>
      <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
        {all ? <option value="">{t('allSites')}</option> : !value && <option value="">{t('chooseSite')}</option>}
        {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
    </div>
  );
}

export const rupees = formatRupees;
export const kwh = (wh: number | null | undefined) => (wh === null || wh === undefined ? '—' : `${formatKwh(wh)} kWh`);

const statusWord: Record<InvoiceStatus, string> = { draft: 'statusDraft', issued: 'statusIssued', void: 'statusVoid' } as never;
export function InvoiceStatusTag({ status }: { status: InvoiceStatus }) {
  return <span className={`tag tag-inv tag-inv-${status}`}>{t(statusWord[status] as never)}</span>;
}

/** What happened to a line, in words; flagged lines carry a marker shape so it is not colour alone. */
export function LineStatus({ line }: { line: BillingLine }) {
  if (line.flags.length === 0) return <span>{t('lineOk')}</span>;
  if (!line.decision) return <span className="tag tag-review"><span aria-hidden="true">!</span> {t('lineFlagged')}</span>;
  return <span>{line.decision.kind === 'bill' ? t('lineBilled') : t('lineExcluded')}</span>;
}

export function tariffSummary(tr: TariffDto): string {
  const gst = tr.gst.enabled ? t('tariffGstOn', { rate: tr.gst.rateBp / 100, gstin: tr.gst.gstin ?? '' }) : t('tariffGstOff');
  return `${t('tariffRate', { rate: rupees(tr.ratePaisePerKwh) })} · ${t('tariffFixed', { fixed: rupees(tr.fixedPaisePerDeviceMonth) })} · ${gst}`;
}

const kwhNum = (v: number) => new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 }).format(v);
export const readingText = (v?: number) => (v === undefined ? '—' : `${kwhNum(v)} kWh`);
