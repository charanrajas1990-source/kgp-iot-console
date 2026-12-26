import { useEffect, useMemo, useState } from 'react';
import { formatDateTime, istMonthKey, type AuditPage } from '@kgp/shared';
import { Icon } from '../../components/Icon.tsx';
import { ApiError, download } from '../../lib/api.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './common.tsx';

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
    const p = new URLSearchParams({ month });
    if (action) p.set('action', action);
    if (result) p.set('result', result);
    if (debounced.user) p.set('user', debounced.user);
    if (debounced.device) p.set('device', debounced.device);
    if (debounced.q) p.set('q', debounced.q);
    return p.toString();
  }, [month, action, result, debounced]);
  const { data, error, reload } = useLoad<AuditPage & { actions: string[] }>(`/manage/audit?${filterQs}&page=${page}&pageSize=50`);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  const exportCsv = async () => {
    setDlError('');
    try { await download(`/manage/audit.csv?${filterQs}`, `kgp-audit-${month}.csv`); } catch (e) { setDlError(e instanceof ApiError ? e.message : t('downloadFailed')); }
  };

  return (
    <>
      <PageHead title={t('auditTitle')} lede={t('auditLede')} actions={<button className="btn" onClick={() => void exportCsv()} disabled={!data || data.total === 0}><Icon name="download" /> {t('exportCsv')}</button>} />
      {dlError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{dlError}</div>}
      <section className="panel">
        <div className="filters" role="search" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
          <div className="field"><label htmlFor="a-month">{t('fMonth')}</label>
            <select id="a-month" className="select" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>{monthList.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></div>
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
                  <td data-label={t('colUser')}>{e.userName ?? t('systemUser')}</td>
                  <td className="primary-cell"><b>{e.action}</b></td>
                  <td data-label={t('colDevice')}>{e.deviceName ?? '—'}</td>
                  <td data-label={t('fResult')}><span className={`mark ${e.result === 'ok' ? 'mark-ok' : 'mark-bad'}`}>{resultWord[e.result]}</span></td>
                  <td data-label={t('colDetail')} style={{ overflowWrap: 'anywhere' }}>{[e.reason, e.detail].filter(Boolean).join(' · ') || '—'}</td>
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
