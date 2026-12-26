import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { can, formatDateTime, formatKwh, monthLabel, rupeesInWords, type BillingLine, type InvoiceDto } from '@kgp/shared';
import { InvoiceStatusTag, kwh, LineStatus, readingText, rupees } from '../components/BillingParts.tsx';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { LogoMark } from '../components/Logo.tsx';
import { api, ApiError, download } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading } from './manage/common.tsx';

const dateOnly = (iso: string) => new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date(iso));
const errs = (e: unknown) => (e instanceof ApiError ? e.all : [t('loadFailed')]);

export function Invoice() {
  const { id = '' } = useParams();
  const me = useMe();
  const nav = useNavigate();
  const { offline } = useOffline();
  const q = useLoad<InvoiceDto>(`/invoices/${encodeURIComponent(id)}`);
  const [flash, setFlash] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<'issue' | 'delete' | 'void' | null>(null);
  const [reason, setReason] = useState('');

  if (q.error && !q.data) return <LoadError error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Loading />;
  const inv = q.data;
  const canBill = can(me, 'generateBills', inv.siteId);
  const draft = inv.status === 'draft';
  const act = async (fn: () => Promise<InvoiceDto | void>, done: string | ((r: InvoiceDto) => string)) => {
    setBusy(true); setErrors([]);
    try {
      const r = await fn();
      if (r) q.setData(r);
      setFlash(typeof done === 'string' ? done : r ? done(r) : ''); setDialog(null);
    } catch (e) {
      setErrors(errs(e)); setDialog(null);
      if (e instanceof ApiError && e.status === 409) q.reload();
    } finally { setBusy(false); }
  };
  const solarWh = inv.generation.reduce((s, g) => s + (g.generatedWh ?? 0), 0);
  const billed = inv.lines.filter((l) => l.included);
  const leftOut = inv.lines.filter((l) => !l.included && l.decision);

  return (
    <>
      <div className="toolbar no-print" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
        <Link to={`/billing?month=${inv.month}&site=${inv.siteId}`} className="btn btn-quiet"><Icon name="back" /> {t('invoiceBack')}</Link>
        <div className="toolbar">
          {!draft && <button className="btn" onClick={() => window.print()}><Icon name="printer" /> {t('invoicePrint')}</button>}
          <button className="btn" onClick={() => void download(`/invoices/${inv.id}/csv`, 'invoice.csv').catch((e) => setErrors(errs(e)))} disabled={offline}><Icon name="download" /> {t('invoiceCsv')}</button>
          {draft && canBill && <>
            <button className="btn" disabled={busy || offline} onClick={() => void act(() => api<InvoiceDto>('POST', `/invoices/${inv.id}/recalculate`, { computedAt: inv.computedAt }), t('invoiceRecalcDone'))}>{t('invoiceRecalc')}</button>
            <button className="btn" disabled={busy || offline} onClick={() => setDialog('delete')}>{t('invoiceDelete')}</button>
            <button className="btn btn-primary" disabled={busy || offline} onClick={() => { setErrors([]); setDialog('issue'); }}>{t('invoiceIssue')}</button>
          </>}
          {inv.status === 'issued' && can(me, 'manageTariff') && <button className="btn" disabled={busy || offline} onClick={() => { setReason(''); setDialog('void'); }}>{t('invoiceVoid')}</button>}
        </div>
      </div>
      <Flash text={flash} />
      <FormErrors errors={errors} />

      {draft && (canBill ? inv.lines.some((l) => l.flags.length) : false) && (
        <ReviewPanel inv={inv} disabled={busy || offline} onSaved={(r) => { q.setData(r); setErrors([]); }} onError={(e) => { setErrors(errs(e)); if (e instanceof ApiError && e.status === 409) q.reload(); }} />
      )}

      <article className={`invoice invoice-${inv.status}`} aria-labelledby="inv-title">
        {draft && <div className="invoice-banner" role="note">{t('invoiceDraftBanner')}</div>}
        {inv.status === 'void' && <div className="invoice-banner" role="note">{t('invoiceVoidBanner', { time: formatDateTime(inv.voidedAt!), name: inv.voidedByName ?? '', reason: inv.voidReason ?? '' })}</div>}
        {inv.status === 'issued' && <p className="hint no-print" style={{ margin: '0 0 12px' }}>{t('invoiceIssuedBanner')}</p>}
        <header className="invoice-head">
          <div className="invoice-seller">
            <LogoMark size={34} />
            <div>
              <b>{inv.seller.name}</b>
              {inv.seller.address ? <span className="pre">{inv.seller.address}</span> : <span className="muted">{t('invoiceNoAddress')}</span>}
              {inv.seller.phone && <span>{inv.seller.phone}</span>}
              {inv.seller.email && <span>{inv.seller.email}</span>}
              {inv.tariff.gst.enabled && inv.tariff.gst.gstin && <span className="mono">GSTIN {inv.tariff.gst.gstin}</span>}
            </div>
          </div>
          <div className="invoice-title">
            <h1 id="inv-title">{draft ? t('invoiceDraftTitle') : t('invoiceTitle')} <InvoiceStatusTag status={inv.status} /></h1>
            <dl className="facts">
              <dt>{t('invoiceNumber')}</dt><dd className="mono">{inv.number ?? '—'}</dd>
              <dt>{t('invoiceDate')}</dt><dd>{inv.issuedAt ? dateOnly(inv.issuedAt) : '—'}</dd>
              <dt>{t('invoicePeriod')}</dt><dd>{monthLabel(inv.month)}</dd>
            </dl>
          </div>
        </header>
        <div className="invoice-to">
          <h2>{t('invoiceTo')}</h2>
          <b>{inv.billTo.name}</b>
          {inv.billTo.address && <span className="pre">{inv.billTo.address}</span>}
          <span className="muted">{t('site')}: {inv.siteName}</span>
        </div>

        <table className="ltable invoice-lines">
          <caption className="sr-only">{t('invoiceDevicesBilled', { n: billed.length })}</caption>
          <thead><tr>
            <th scope="col">{t('colDevice')}</th><th scope="col" className="n">{t('colOpening')}</th><th scope="col" className="n">{t('colClosing')}</th>
            <th scope="col" className="n">{t('colUsage')}</th><th scope="col" className="n">{t('invoiceEnergy')}</th><th scope="col" className="n">{t('invoiceFixed')}</th>
            {inv.tariff.gst.enabled && <th scope="col" className="n">{t('invoiceGst')}</th>}<th scope="col" className="n">{t('colAmount')}</th>
          </tr></thead>
          <tbody>
            {billed.map((l) => (
              <tr key={l.deviceId}>
                <td className="primary-cell"><b>{l.deviceName}</b>{l.decision && <small>{t('invoiceDecided', { kind: t('lineBilled'), name: l.decision.byName, note: l.decision.note })}</small>}</td>
                <td data-label={t('colOpening')} className="n">{l.role === 'sessions' ? '—' : readingText(l.openingKwh)}</td>
                <td data-label={t('colClosing')} className="n">{l.role === 'sessions' ? '—' : readingText(l.closingKwh)}</td>
                <td data-label={t('colUsage')} className="n">{kwh(l.usageWh)}</td>
                <td data-label={t('invoiceEnergy')} className="n">{rupees(l.energyPaise)}</td>
                <td data-label={t('invoiceFixed')} className="n">{rupees(l.fixedPaise)}</td>
                {inv.tariff.gst.enabled && <td data-label={t('invoiceGst')} className="n">{rupees(l.gstPaise)}</td>}
                <td data-label={t('colAmount')} className="n"><b>{rupees(l.totalPaise)}</b></td>
              </tr>
            ))}
          </tbody>
        </table>
        <dl className="totals">
          <dt>{t('colUsage')}</dt><dd>{kwh(inv.totals.usageWh)}</dd>
          <dt>{t('invoiceEnergy')}</dt><dd>{rupees(inv.totals.energyPaise)}</dd>
          <dt>{t('invoiceFixed')}</dt><dd>{rupees(inv.totals.fixedPaise)}</dd>
          {inv.tariff.gst.enabled && <><dt>{t('invoiceGst')} ({inv.tariff.gst.rateBp / 100} %{inv.tariff.gst.sac ? `, SAC ${inv.tariff.gst.sac}` : ''})</dt><dd>{rupees(inv.totals.gstPaise)}</dd></>}
          <dt className="grand">{t('invoiceTotal')}</dt><dd className="grand">{rupees(inv.totals.totalPaise)}</dd>
        </dl>
        <p className="invoice-words"><span className="muted">{t('invoiceInWords')}:</span> {rupeesInWords(inv.totals.totalPaise)}</p>
        {leftOut.length > 0 && (
          <div className="invoice-notes">
            <h2>{t('invoiceLeftOut')}</h2>
            <ul>{leftOut.map((l) => <li key={l.deviceId}><b>{l.deviceName}</b>: {l.decision!.note} <span className="muted">({l.decision!.byName})</span></li>)}</ul>
          </div>
        )}
        <div className="invoice-notes">
          <p>{t('invoiceTariffLine', { rate: rupees(inv.tariff.ratePaisePerKwh), fixed: rupees(inv.tariff.fixedPaisePerDeviceMonth) })} {t('invoiceReadingsNote')}</p>
          {inv.generation.length > 0 && <p>{t('invoiceSolarNote', { kwh: formatKwh(solarWh) })}</p>}
          <p className="muted">{t('invoiceComputed', { time: formatDateTime(inv.computedAt) })}{inv.issuedByName ? ` · ${t('statusIssued')}: ${inv.issuedByName}` : ''}</p>
        </div>
      </article>

      <Dialog open={dialog === 'issue'} role="alertdialog" title={t('invoiceIssueTitle')} onClose={() => setDialog(null)} footer={<>
        <button className="btn" onClick={() => setDialog(null)}>{t('cancel')}</button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void act(
          () => api<InvoiceDto>('POST', `/invoices/${inv.id}/issue`, { computedAt: inv.computedAt }),
          (r) => t('invoiceIssued', { number: r.number ?? '' }),
        )}>{t('invoiceIssue')}</button>
      </>}>
        <p>{t('invoiceIssueBody', { total: rupees(inv.totals.totalPaise) })}</p>
      </Dialog>
      <Dialog open={dialog === 'delete'} role="alertdialog" title={t('invoiceDeleteTitle')} onClose={() => setDialog(null)} footer={<>
        <button className="btn" onClick={() => setDialog(null)}>{t('cancel')}</button>
        <button className="btn btn-danger" disabled={busy} onClick={() => void act(async () => {
          await api('DELETE', `/invoices/${inv.id}`);
          nav(`/billing?month=${inv.month}&site=${inv.siteId}`);
        }, t('invoiceDeleted'))}>{t('invoiceDelete')}</button>
      </>}>
        <p>{t('invoiceDeleteBody')}</p>
      </Dialog>
      <Dialog open={dialog === 'void'} role="alertdialog" title={t('invoiceVoidTitle', { number: inv.number ?? '' })} onClose={() => setDialog(null)} footer={<>
        <button className="btn" onClick={() => setDialog(null)}>{t('cancel')}</button>
        <button className="btn btn-danger" disabled={busy || reason.trim().length < 5} onClick={() => void act(() => api<InvoiceDto>('POST', `/invoices/${inv.id}/void`, { reason }), t('invoiceVoided'))}>{t('invoiceVoid')}</button>
      </>}>
        <p>{t('invoiceVoidBody')}</p>
        <div className="field"><label htmlFor="inv-reason">{t('invoiceVoidReason')}</label>
          <textarea id="inv-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></div>
      </Dialog>
    </>
  );
}

function ReviewPanel({ inv, disabled, onSaved, onError }: { inv: InvoiceDto; disabled: boolean; onSaved: (i: InvoiceDto) => void; onError: (e: unknown) => void }) {
  const flagged = inv.lines.filter((l) => l.flags.length);
  return (
    <section className="panel no-print" style={{ marginBottom: 16 }} aria-labelledby="rv-title">
      <div className="panel-head"><h2 id="rv-title">{t('reviewTitle')}</h2></div>
      <div className="panel-body" style={{ display: 'grid', gap: 16 }}>
        <p style={{ margin: 0 }} className="hint">{inv.needsReview === 0 ? t('reviewAllDone') : t('reviewLede')}</p>
        {flagged.map((l) => <ReviewLine key={l.deviceId} inv={inv} line={l} disabled={disabled} onSaved={onSaved} onError={onError} />)}
      </div>
    </section>
  );
}

function ReviewLine({ inv, line, disabled, onSaved, onError }: { inv: InvoiceDto; line: BillingLine; disabled: boolean; onSaved: (i: InvoiceDto) => void; onError: (e: unknown) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const decide = async (kind: 'bill' | 'exclude' | 'undo') => {
    setBusy(true);
    try { onSaved(await api<InvoiceDto>('POST', `/invoices/${inv.id}/lines/${line.deviceId}/decision`, { computedAt: inv.computedAt, kind, note })); setNote(''); } catch (e) { onError(e); } finally { setBusy(false); }
  };
  const noteId = `rv-${line.deviceId}`;
  return (
    <div className="review-line">
      <div>
        <b>{line.deviceName}</b> <LineStatus line={line} />
        <div className="mono" style={{ fontSize: 14.5 }}>{readingText(line.openingKwh)} → {readingText(line.closingKwh)} · {kwh(line.usageWh)}</div>
        {line.flags.map((f) => <p key={f.code} className="flag-text" style={{ margin: '4px 0 0' }}>{f.text}</p>)}
      </div>
      {line.decision ? (
        <div className="toolbar">
          <span>{t('invoiceDecided', { kind: line.decision.kind === 'bill' ? t('lineBilled') : t('lineExcluded'), name: line.decision.byName, note: line.decision.note })}</span>
          <button className="btn" disabled={disabled || busy} onClick={() => void decide('undo')}>{t('reviewUndo')}</button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <div className="field"><label htmlFor={noteId}>{t('reviewNote')}</label>
            <input id={noteId} className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <div className="toolbar">
            <button className="btn" disabled={disabled || busy || note.trim().length < 3} onClick={() => void decide('bill')}>{t('reviewBill')}</button>
            <button className="btn" disabled={disabled || busy || note.trim().length < 3} onClick={() => void decide('exclude')}>{t('reviewExclude')}</button>
          </div>
        </div>
      )}
    </div>
  );
}
