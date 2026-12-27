import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { formatDateTime, getType, monthLabel, type BillingLine, type InvoiceDto, type TariffDto } from '@kgp/shared';
import { useOrg } from '../lib/org.ts';
import { t } from '../lib/strings.ts';
import { kwh, readingText, rupees } from './BillingParts.tsx';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';
import { LogoMark } from './Logo.tsx';
import { TypeName } from './Picture.tsx';

/**
 * The invoice of one device, as in the client's prototype. The amounts are the ones on the location's invoice, line for
 * line; before that is issued this says so, because only an issued invoice has a number and is final.
 */
export function BillDialog({ line: l, siteName, month, tariff, invoice, monthComplete, onClose }: {
  line: BillingLine; siteName: string; month: string; tariff: TariffDto; invoice: InvoiceDto | null; monthComplete: boolean; onClose: () => void;
}) {
  const org = useOrg();
  const issued = invoice?.status === 'issued';
  const rows: [string, ReactNode][] = [
    [t('colDevice'), l.deviceName],
    [t('colType'), <TypeName key="t" type={l.typeKey} label={getType(l.typeKey)?.label ?? l.typeKey} />],
    [t('site'), siteName],
    ...(l.role === 'sessions' ? [] : [[t('colOpening'), readingText(l.openingKwh)], [t('colClosing'), readingText(l.closingKwh)]] as [string, ReactNode][]),
    [t('bdEnergy'), kwh(l.usageWh)],
    [t('bdRate'), `${rupees(tariff.ratePaisePerKwh)} / kWh`],
    ...(l.included ? [[t('bdEnergyCharge'), rupees(l.energyPaise)], [t('invoiceFixed'), rupees(l.fixedPaise)], ...(tariff.gst.enabled ? [[`${t('invoiceGst')} (${tariff.gst.rateBp / 100} %)`, rupees(l.gstPaise)]] : [])] as [string, ReactNode][] : []),
  ];
  return (
    <Dialog open className="bill-dialog" title={t('invoiceTitle')} onClose={onClose}
      footer={<>
        {invoice && <Link className="btn btn-quiet" to={`/billing/invoices/${invoice.id}`}>{t('bdWhole')}</Link>}
        <button className="btn" onClick={onClose}>{t('close')}</button>
        <button className="btn btn-primary" onClick={() => window.print()}><Icon name="printer" /> {t('bdPrint')}</button>
      </>}>
      <div className="bill-from"><LogoMark size={44} /><div><b>{invoice?.seller.name ?? org.name}</b>{invoice?.seller.address && <span className="pre">{invoice.seller.address}</span>}</div></div>
      <p className="bill-no"><span className="mono">{issued ? t('bdNumber', { n: invoice.number ?? '' }) : t('bdNoNumber')}</span> <span>{monthLabel(month)}</span>{issued && invoice.issuedAt && <span>{t('bdIssued', { when: formatDateTime(invoice.issuedAt) })}</span>}</p>
      {!issued && <p className="info-box">{t(monthComplete ? 'bdDraft' : 'bdRunning')}</p>}
      <dl className="bill-box">
        {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="num">{v}</dd></div>)}
        <div className="bill-total"><dt>{t('bdTotal')}</dt><dd className="num">{l.included ? rupees(l.totalPaise) : t('bdNotBilled')}</dd></div>
      </dl>
      {l.flags.map((f) => <p key={f.code} className="flag-text">{f.text}</p>)}
      {l.decision && <p className="hint">{t('invoiceDecided', { kind: t(l.decision.kind === 'bill' ? 'lineBilled' : 'lineExcluded'), name: l.decision.byName, note: l.decision.note })}</p>}
    </Dialog>
  );
}
