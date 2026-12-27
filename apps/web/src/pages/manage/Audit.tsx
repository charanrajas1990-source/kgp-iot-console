import { useEffect, useMemo, useState } from 'react';
import { formatDateTime, istMonthKey, type AuditDto, type AuditPage } from '@kgp/shared';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError, download } from '../../lib/api.ts';
import { downloadTable, type TableFormat } from '../../lib/sheets.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './common.tsx';

/** A command is written down when it goes out (Pending or Sent) and again when the device answers (Confirmed). */
function resultText(e: AuditDto): string {
  if (e.result === 'ok' && (e.action === 'Command' || e.action === 'Reboot')) return t(/waiting for device/i.test(e.detail ?? '') ? 'resultPending' : 'resultSent');
  if (e.result === 'ok' && (e.action === 'Command result' || e.action === 'Reboot result')) return t('resultConfirmed');
  return resultWord[e.result];
}
const resultWord = { ok: t('resultOk'), denied: t('resultDenied'), failed: t('resultFailed') } as const;

/** The last 12 IST months, newest first. */
function months(): { key: string; label: string }[] {
  const now = new Date();
  const fmt = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const out: { key: string; label: string }[] = [];
  const cur = istMonthKey(now);
  let [y, m] = cur.split('-').map(Number) as [number, number];
  for (let i = 0; i < 12; i++) {
    const key = `${y}-${String(m).padStart(2, '0')}`;
    out.push({ key, label: fmt.format(new Date(Date.UTC(y, m - 1, 15))) });
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
  }
  return out;
}

export function Audit() {
  const monthList = useMemo(months, []);
  const [month, setMonth] = useState(monthList[0]!.key);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState('');
  const [result, setResult] = useState('');
  const [user, setUser] = useState('');
  const [device, setDevice] = useState('');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState({ user: '', device: '', q: '' });
  const [page, setPage] = useState(1);
  const [dlError, setDlError] = useState('');
  useEffect(() => { const id = setTimeout(() => { setDebounced({ user, device, q }); setPage(1); }, 300); return () => clearTimeout(id); }, [user, device, q]);

  const filterQs = useMemo(() => {
    const p = new URLSearchParams(from || to ? { ...(from ? { from } : {}), ...(to ? { to } : {}) } : { month });
    if (action) p.set('action', action);
    if (result) p.set('result', result);
    if (debounced.user) p.set('user', debounced.user);
    if (debounced.device) p.set('device', debounced.device);
    if (debounced.q) p.set('q', debounced.q);
    return p.toString();
  }, [month, from, to, action, result, debounced]);
  const { data, error, reload } = useLoad<AuditPage & { actions: string[] }>(`/manage/audit?${filterQs}&page=${page}&pageSize=50`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const save = async (format: TableFormat) => {
    setDlError('');
    try {
      if (format === 'csv') { await download(`/manage/audit.csv?${filterQs}`, `kgp-audit-${month}.csv`); return; }
      const r = await api<{ month: string; entries: AuditDto[]; truncated: boolean }>('GET', `/manage/audit/export?${filterQs}`);
      await downloadTable({
        fileName: `kgp-audit-${r.month.replaceAll(' ', '-')}`, title: t('auditTitle'), subtitle: [r.month, t('exportedOn', { when: formatDateTime(new Date().toISOString()) }), ...(r.truncated ? [t('auditTruncated')] : [])],
        head: [t('colTime'), t('colUser'), t('colRole'), t('colAction'), t('colDevice'), t('fResult'), t('colReason'), t('colDetail'), t('colAddress')],
        rows: r.entries.map((e) => [formatDateTime(e.at), e.userName ?? t('systemUser'), e.role ?? '', e.action, e.deviceName ?? '', resultText(e), e.reason ?? '', e.detail ?? '', e.ip ?? '']),
      }, format);
    } catch (e) { setDlError(e instanceof ApiError ? e.message : t('downloadFailed')); }
  };

  return (
    <>
      <PageHead title={t('auditTitle')} lede={t('auditLede')} actions={([['xlsx', 'exportExcel'], ['pdf', 'exportPdf'], ['csv', 'exportCsv']] as const).map(([f, k]) => <button key={f} className="btn" onClick={() => void save(f)} disabled={!data || data.total === 0}><Icon name="download" /> {t(k)}</button>)} />
      {dlError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{dlError}</div>}
      <section className="panel">
        <div className="filters" role="search" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          <div className="field"><label htmlFor="a-month">{t('fMonth')}</label>
            <select id="a-month" className="select" value={month} disabled={Boolean(from || to)} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>{monthList.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></div>
          <div className="field"><label htmlFor="a-from">{t('fFrom')}</label><input id="a-from" className="input" type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></div>
          <div className="field"><label htmlFor="a-to">{t('fTo')}</label><input id="a-to" className="input" type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></div>
          <div className="field"><label htmlFor="a-action">{t('fAction')}</label>
            <select id="a-action" className="select" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }}>
              <option value="">{t('allActions')}</option>{(data?.actions ?? []).map((a) => <option key={a} value={a}>{a}</option>)}
            </select></div>
          <div className="field"><label htmlFor="a-result">{t('fResult')}</label>
            <select id="a-result" className="select" value={result} onChange={(e) => { setResult(e.target.value); setPage(1); }}>
              <option value="">{t('allResults')}</option><option value="ok">{t('resultOk')}</option><option value="denied">{t('resultDenied')}</option><option value="failed">{t('resultFailed')}</option>
            </select></div>
          <div className="field"><label htmlFor="a-user">{t('fUser')}</label><input id="a-user" className="input" type="search" value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" /></div>
          <div className="field"><label htmlFor="a-dev">{t('fDevice')}</label><input id="a-dev" className="input" type="search" value={device} onChange={(e) => setDevice(e.target.value)} autoComplete="off" /></div>
          <div className="field"><label htmlFor="a-q">{t('fText')}</label><input id="a-q" className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" /></div>
        </div>
        {data?.truncated && <div className="warn-box" style={{ margin: 12 }}>{t('auditTruncated')}</div>}
        {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.entries.length === 0 ? (
          <div className="empty"><h3>{t('auditEmpty')}</h3><p>{t('auditEmptyHint')}</p></div>
        ) : (
          <table className="ltable">
            <caption className="sr-only">{t('auditTitle')}, {data.total}</caption>
            <thead><tr><th scope="col">{t('colTime')}</th><th scope="col">{t('colUser')}</th><th scope="col">{t('colAction')}</th><th scope="col">{t('colDevice')}</th><th scope="col">{t('fResult')}</th><th scope="col">{t('colDetail')}</th></tr></thead>
            <tbody>
              {data.entries.map((e) => (
                <tr key={`${e.at}-${e.id}`}>
                  <td data-label={t('colTime')} className="num" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(e.at)}</td>
                  <td data-label={t('colUser')}>{e.userName ?? t('systemUser')}{e.role && <small style={{ display: 'block', fontFamily: 'inherit' }}>{e.role}</small>}</td>
                  <td className="primary-cell"><b>{e.action}</b></td>
                  <td data-label={t('colDevice')}>{e.deviceName ?? '—'}</td>
                  <td data-label={t('fResult')}><span className={`mark ${e.result === 'ok' ? 'mark-ok' : 'mark-bad'}`}>{resultText(e)}</span></td>
                  <td data-label={t('colDetail')} style={{ overflowWrap: 'anywhere' }}>{[e.reason, e.detail].filter(Boolean).join(' · ') || '—'}{e.ip && <small className="mono muted" style={{ display: 'block' }}>{t('auditFrom', { ip: e.ip })}</small>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {data && pages > 1 && (
          <div className="pager">
            <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('prev')}</button>
            <span className="num">{t('pageOf', { page, pages })}</span>
            <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('next')}</button>
          </div>
        )}
      </section>
    </>
  );
}
