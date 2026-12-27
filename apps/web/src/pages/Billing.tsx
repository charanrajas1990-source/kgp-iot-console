import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import {
  can, formatDateTime, getType, istMonthKey, monthLabel, nextMonthKey, prevMonthKey,
  type BillingPreview, type FleetResponse, type InvoiceDto, type InvoiceSummary, type TariffDto,
} from '@kgp/shared';
import { InvoiceStatusTag, kwh, LineStatus, MonthSelect, readingText, rupees, SiteSelect, tariffSummary } from '../components/BillingParts.tsx';
import { TypeName } from '../components/Picture.tsx';
import { StatRow } from '../components/StatRow.tsx';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

export function Billing() {
  const me = useMe();
  const nav = useNavigate();
  const { offline } = useOffline();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? prevMonthKey(istMonthKey(new Date()));
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const site = params.get('site') ?? sites[0]?.id ?? '';
  const set = (k: 'month' | 'site', v: string) => { const p = new URLSearchParams(params); p.set(k, v); if (k === 'month' && site) p.set('site', site); setParams(p, { replace: true }); };

  useEffect(() => { api<FleetResponse>('GET', '/fleet?pageSize=1').then((r) => setSites(r.sites)).catch(() => undefined); }, []);
  const preview = useLoad<BillingPreview>(site ? `/billing/preview?month=${month}&site=${encodeURIComponent(site)}` : null);
  const invoices = useLoad<{ invoices: InvoiceSummary[] }>(`/invoices?month=${month}`);
  const tariffs = useLoad<{ tariffs: TariffDto[] }>('/tariffs');
  const [making, setMaking] = useState(false);
  const [makeErr, setMakeErr] = useState<string[]>([]);
  const [addTariff, setAddTariff] = useState(false);
  const [flash, setFlash] = useState('');

  const make = async () => {
    setMaking(true); setMakeErr([]);
    try {
      const inv = await api<InvoiceDto>('POST', '/invoices', { month, siteId: site });
      nav(`/billing/invoices/${inv.id}`);
    } catch (e) {
      setMakeErr(e instanceof ApiError ? (e.errors?.length ? e.errors : [e.message]) : [t('loadFailed')]);
      preview.reload(); invoices.reload();
    } finally { setMaking(false); }
  };

  const p = preview.data?.month === month && preview.data.siteId === site ? preview.data : null;
  const canBill = can(me, 'generateBills', site);

  return (
    <>
      <PageHead title={t('billingTitle')} lede={t('billingLede')} />
      <Flash text={flash} />
      <div className="toolbar" style={{ marginBottom: 16, alignItems: 'flex-end' }}>
        <MonthSelect id="bl-month" value={month} onChange={(m) => set('month', m)} />
        {sites.length > 0 && <SiteSelect id="bl-site" value={site} sites={sites} onChange={(s) => set('site', s)} />}
      </div>

      {preview.error && !p ? <LoadError error={preview.error} onRetry={preview.reload} /> : !p ? <Loading /> : (
        <>
          {!p.monthComplete && <div className="info-box" style={{ marginBottom: 12 }}>{t('billingRunning', { month: monthLabel(month) })}</div>}
          {p.needsReview > 0 && <div className="review-box" style={{ marginBottom: 12 }}><b aria-hidden="true">! </b>{p.needsReview === 1 ? t('billingNeedsReviewOne') : t('billingNeedsReview', { n: p.needsReview })}</div>}
          <FormErrors errors={makeErr} />
          <StatRow label={t('billingTitle')} items={[
            { picture: '📅', label: t('blPeriod'), value: monthLabel(month) }, { picture: '📟', label: t('blMetered'), value: p.lines.length },
            { picture: '⚡', label: t('blEnergy'), value: kwh(p.totals.usageWh) }, { picture: '🧾', label: t('blDue'), value: rupees(p.totals.totalPaise) },
          ]} />
          <section className="panel" aria-labelledby="bl-lines">
            <div className="panel-head">
              <h2 id="bl-lines">{t('billingLines')} · {p.siteName}, {monthLabel(month)}</h2>
              <div className="toolbar">
                {p.invoice ? (
                  <Link className="btn btn-primary" to={`/billing/invoices/${p.invoice.id}`}>
                    {p.invoice.status === 'draft' ? t('billingOpenDraft') : `${t('billingOpenInvoice')} ${p.invoice.number ?? ''}`}
                  </Link>
                ) : canBill && p.monthComplete && p.lines.length > 0 && (
                  <button className="btn btn-primary" onClick={() => void make()} disabled={making || offline}>{making ? t('billingMaking') : t('billingMake')}</button>
                )}
              </div>
            </div>
            {p.lines.length === 0 ? <p className="panel-body muted">{t('billingNoMeters')}</p> : (
              <>
                <table className="ltable">
                  <caption className="sr-only">{t('billingLines')}</caption>
                  <thead><tr>
                    <th scope="col">{t('colDevice')}</th><th scope="col">{t('colOpening')}</th><th scope="col">{t('colClosing')}</th>
                    <th scope="col" className="n">{t('colUsage')}</th><th scope="col" className="n">{t('colAmount')}</th><th scope="col">{t('colStatus')}</th>
                  </tr></thead>
                  <tbody>
                    {p.lines.map((l) => (
                      <tr key={l.deviceId} className={l.included ? '' : 'is-muted'}>
                        <td className="primary-cell"><Link to={`/devices/${l.deviceId}`}>{l.deviceName}</Link><small><TypeName type={l.typeKey} label={getType(l.typeKey)?.label ?? ''} /></small><small>{l.role === 'sessions' ? t('invoiceSessionsHint') : t('invoiceRegisterHint')}</small></td>
                        <td data-label={t('colOpening')} className="num">{readingText(l.openingKwh)}{l.openingAt && <small>{formatDateTime(l.openingAt)}</small>}</td>
                        <td data-label={t('colClosing')} className="num">{readingText(l.closingKwh)}{l.closingAt && <small>{formatDateTime(l.closingAt)}</small>}</td>
                        <td data-label={t('colUsage')} className="n">{kwh(l.usageWh)}</td>
                        <td data-label={t('colAmount')} className="n">{l.included ? rupees(l.totalPaise) : '—'}</td>
                        <td data-label={t('colStatus')}>
                          <LineStatus line={l} />
                          {l.flags.map((f) => <small key={f.code} className="flag-text">{f.text}</small>)}
                          {l.notes.map((n) => <small key={n} className="muted">{n}</small>)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <dl className="totals">
                  <dt>{t('colUsage')}</dt><dd>{kwh(p.totals.usageWh)}</dd>
                  <dt>{t('invoiceEnergy')}</dt><dd>{rupees(p.totals.energyPaise)}</dd>
                  <dt>{t('invoiceFixed')}</dt><dd>{rupees(p.totals.fixedPaise)}</dd>
                  {p.tariff.gst.enabled && <><dt>{t('invoiceGst')}</dt><dd>{rupees(p.totals.gstPaise)}</dd></>}
                  <dt className="grand">{t('invoiceTotal')}</dt><dd className="grand">{rupees(p.totals.totalPaise)}</dd>
                </dl>
                {p.needsReview > 0 && <p className="hint totals-note">{t('billingTotalsPending', { n: p.needsReview })}</p>}
              </>
            )}
          </section>

          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="bl-gen">
            <div className="panel-head"><h2 id="bl-gen">{t('billingGeneration')}</h2></div>
            {p.generation.length === 0 ? <p className="panel-body muted">{t('billingGenerationNone')}</p> : (
              <table className="ltable">
                <caption className="sr-only">{t('billingGeneration')}</caption>
                <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col" className="n">{t('colGenerated')}</th><th scope="col">{t('colStatus')}</th></tr></thead>
                <tbody>
                  {p.generation.map((g) => (
                    <tr key={g.deviceId}>
                      <td className="primary-cell"><Link to={`/devices/${g.deviceId}`}>{g.deviceName}</Link></td>
                      <td data-label={t('colGenerated')} className="n">{kwh(g.generatedWh)}</td>
                      <td data-label={t('colStatus')}>{g.flags.length ? g.flags.map((f) => <small key={f.code} className="flag-text">{f.text}</small>) : t('lineOk')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="bl-inv">
        <div className="panel-head"><h2 id="bl-inv">{t('billingInvoices', { month: monthLabel(month) })}</h2></div>
        {invoices.error && !invoices.data ? <p className="panel-body" role="alert">{offline ? t('offlineNeedsConnection') : invoices.error.message}</p>
          : !invoices.data ? <div className="panel-body"><div className="skeleton" /></div>
          : invoices.data.invoices.length === 0 ? <p className="panel-body muted">{t('billingInvoicesEmpty')}</p> : (
            <table className="ltable">
              <caption className="sr-only">{t('billingInvoices', { month: monthLabel(month) })}</caption>
              <thead><tr><th scope="col">{t('colSite')}</th><th scope="col">{t('colNumber')}</th><th scope="col">{t('colStatus')}</th><th scope="col" className="n">{t('colTotal')}</th></tr></thead>
              <tbody>
                {invoices.data.invoices.map((i) => (
                  <tr key={i.id} className={i.status === 'void' ? 'is-muted' : ''}>
                    <td className="primary-cell"><Link to={`/billing/invoices/${i.id}`}>{i.siteName}</Link></td>
                    <td data-label={t('colNumber')} className="num">{i.number ?? '—'}{i.issuedAt && <small>{formatDateTime(i.issuedAt)}</small>}</td>
                    <td data-label={t('colStatus')}><InvoiceStatusTag status={i.status} /></td>
                    <td data-label={t('colTotal')} className="n">{rupees(i.totalPaise)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </section>

      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="bl-tariff">
        <div className="panel-head">
          <h2 id="bl-tariff">{t('tariffTitle')}</h2>
          {can(me, 'manageTariff') && <button className="btn" onClick={() => setAddTariff(true)} disabled={offline}>{t('tariffAdd')}</button>}
        </div>
        <div className="panel-body">
          {p && <p style={{ margin: '0 0 8px' }}><b>{t('tariffInForce', { month: monthLabel(month) })}:</b> {tariffSummary(p.tariff)}</p>}
          {p?.tariff.builtIn && <p className="hint muted" style={{ margin: '0 0 8px' }}>{t('tariffBuiltIn')}</p>}
          {tariffs.data && !tariffs.data.tariffs[0]?.builtIn && (
            <table className="ltable">
              <caption>{t('tariffHistory')}</caption>
              <thead><tr><th scope="col">{t('tariffFrom')}</th><th scope="col">{t('tariffTitle')}</th></tr></thead>
              <tbody>
                {[...tariffs.data.tariffs].reverse().map((tr) => (
                  <tr key={tr.id}>
                    <td className="num" style={{ whiteSpace: 'nowrap' }}>{monthLabel(tr.effectiveFrom.slice(0, 7))}</td>
                    <td data-label={t('tariffTitle')}>{tariffSummary(tr)}{tr.note && <small>{tr.note}</small>}<small>{t('tariffBy', { name: tr.createdByName })}, {formatDateTime(tr.createdAt)}</small></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {addTariff && <AddTariff onClose={() => setAddTariff(false)} onDone={() => { setAddTariff(false); setFlash(t('tariffSaved')); tariffs.reload(); preview.reload(); }} />}
    </>
  );
}

const toPaise = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);

function AddTariff({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const first = istMonthKey(new Date());
  const months = [first];
  while (months.length < 13) months.push(nextMonthKey(months.at(-1)!));
  const [from, setFrom] = useState(nextMonthKey(first));
  const [rate, setRate] = useState('7.50');
  const [fixed, setFixed] = useState('25.00');
  const [gst, setGst] = useState(false);
  const [gstRate, setGstRate] = useState('18');
  const [gstin, setGstin] = useState('');
  const [sac, setSac] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true); setErrors([]);
    const bad: string[] = [];
    if (!/^\d+(\.\d{1,2})?$/.test(rate)) bad.push(t('tariffRateLabel'));
    if (!/^\d+(\.\d{1,2})?$/.test(fixed.replace(/,/g, ''))) bad.push(t('tariffFixedLabel'));
    if (gst && !/^\d+(\.\d{1,2})?$/.test(gstRate)) bad.push(t('tariffGstRate'));
    if (bad.length) { setErrors(bad.map((b) => `${b}: enter an amount like 7.50`)); setBusy(false); return; }
    try {
      await api('POST', '/tariffs', {
        effectiveFrom: `${from}-01`, ratePaisePerKwh: toPaise(rate), fixedPaisePerDeviceMonth: toPaise(fixed),
        gst: { enabled: gst, rateBp: Math.round(Number(gstRate) * 100), ...(gst ? { gstin: gstin.trim().toUpperCase(), ...(sac.trim() ? { sac: sac.trim() } : {}) } : {}) },
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      onDone();
    } catch (e) {
      setErrors(e instanceof ApiError ? (e.errors?.length ? e.errors : [e.message]) : [t('loadFailed')]);
    } finally { setBusy(false); }
  };
  return (
    <Dialog open title={t('tariffAddTitle')} onClose={onClose} footer={<>
      <button className="btn" onClick={onClose}>{t('cancel')}</button>
      <button className="btn btn-primary" onClick={() => void save()} disabled={busy}>{t('tariffSave')}</button>
    </>}>
      <p className="hint" style={{ marginTop: 0 }}>{t('tariffAddLede')}</p>
      <FormErrors errors={errors} />
      <div style={{ display: 'grid', gap: 12 }}>
        <div className="field"><label htmlFor="tf-from">{t('tariffStartMonth')}</label>
          <select id="tf-from" className="select" value={from} onChange={(e) => setFrom(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</select></div>
        <div className="field"><label htmlFor="tf-rate">{t('tariffRateLabel')}</label><input id="tf-rate" className="input" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></div>
        <div className="field"><label htmlFor="tf-fixed">{t('tariffFixedLabel')}</label><input id="tf-fixed" className="input" inputMode="decimal" value={fixed} onChange={(e) => setFixed(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={gst} onChange={(e) => setGst(e.target.checked)} /> {t('tariffGstEnable')}</label>
        {gst && <>
          <div className="field"><label htmlFor="tf-gr">{t('tariffGstRate')}</label><input id="tf-gr" className="input" inputMode="decimal" value={gstRate} onChange={(e) => setGstRate(e.target.value)} /></div>
          <div className="field"><label htmlFor="tf-gstin">{t('tariffGstin')}</label><input id="tf-gstin" className="input mono" maxLength={15} autoCapitalize="characters" value={gstin} onChange={(e) => setGstin(e.target.value)} /></div>
          <div className="field"><label htmlFor="tf-sac">{t('tariffSac')}</label><input id="tf-sac" className="input mono" inputMode="numeric" maxLength={8} value={sac} onChange={(e) => setSac(e.target.value)} /></div>
        </>}
        <div className="field"><label htmlFor="tf-note">{t('tariffNote')}</label><input id="tf-note" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      </div>
    </Dialog>
  );
}
