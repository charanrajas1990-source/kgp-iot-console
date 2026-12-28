import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { can, formatDateTime, type AlertDto, type AlertsPage, type FleetResponse } from '@kgp/shared';
import { AckDialog, AlertStateTag, emailWord, latestText, problemText } from '../components/AlertParts.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useLive } from '../lib/live.ts';
import { t } from '../lib/strings.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

type Tab = 'active' | 'unacknowledged' | 'all';

export function Alerts() {
  const me = useMe();
  const live = useLive();
  const [tab, setTab] = useState<Tab>('active');
  const [site, setSite] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<AlertsPage | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const [acking, setAcking] = useState<AlertDto | null>(null);
  const [flash, setFlash] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => { api<FleetResponse>('GET', '/fleet?pageSize=1').then((r) => setSites(r.sites)).catch(() => undefined); }, []);
  useEffect(() => {
    let alive = true;
    const q = new URLSearchParams({ status: tab, page: String(page), pageSize: '50', ...(site ? { site } : {}) });
    api<AlertsPage>('GET', `/alerts?${q.toString()}`)
      .then((r) => { if (alive) { setData(r); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', t('loadFailed'))); });
    return () => { alive = false; };
  }, [tab, site, page, reload, live.alertTick]);

  const anyLifeSafety = data?.alerts.some((a) => a.lifeSafety);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const tabs: { key: Tab; label: string; n?: number }[] = [
    { key: 'active', label: t('alertsTabActive'), ...(data ? { n: data.counts.active } : {}) },
    { key: 'unacknowledged', label: t('alertsTabUnacked'), ...(data ? { n: data.counts.unacknowledged } : {}) },
    { key: 'all', label: t('alertsTabAll') },
  ];

  return (
    <>
      <PageHead title={t('alertsTitle')} lede={t('alertsLede')}
        actions={can(me, 'manageSettings') && <Link className="btn" to="/alerts/rules">{t('alertsRulesLink')}</Link>} />
      <Flash text={flash} />
      {anyLifeSafety && <div className="notice-safety" style={{ marginBottom: 12 }}>{t('lifeSafety')}</div>}
      <div className="toolbar" style={{ marginBottom: 12, justifyContent: 'space-between' }}>
        <div className="seg" role="group" aria-label={t('alertsTitle')}>
          {tabs.map((x) => (
            <button key={x.key} type="button" aria-pressed={tab === x.key} onClick={() => { setTab(x.key); setPage(1); }}>
              {x.label}{x.n !== undefined && <span className="num"> ({x.n})</span>}
            </button>
          ))}
        </div>
        {sites.length > 1 && (
          <div className="field" style={{ minWidth: 200 }}>
            <label htmlFor="al-site" className="sr-only">{t('filterSite')}</label>
            <select id="al-site" className="select" value={site} onChange={(e) => { setSite(e.target.value); setPage(1); }}>
              <option value="">{t('allSites')}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
      </div>
      {error && !data ? <LoadError error={error} onRetry={() => setReload((x) => x + 1)} /> : !data ? <Loading /> : data.alerts.length === 0 ? (
        <div className="panel empty"><h3>{t('alertsEmpty')}</h3><p>{tab === 'active' ? t('alertsEmptyActive') : t('alertsEmptyOther')}</p></div>
      ) : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('alertsTitle')}, {data.total}</caption>
            <thead><tr>
              <th scope="col">{t('colDevice')}</th><th scope="col">{t('colProblem')}</th><th scope="col">{t('colOpened')}</th>
              <th scope="col">{t('colStatus')}</th><th scope="col">{t('colAck')}</th><th scope="col">{t('colEmail')}</th>
              <th scope="col"><span className="sr-only">{t('alertAck')}</span></th>
            </tr></thead>
            <tbody>
              {data.alerts.map((a) => (
                <tr key={a.id}>
                  <td className="primary-cell"><Link to={`/devices/${a.deviceId}`}>{a.deviceName}</Link><small style={{ fontFamily: 'inherit' }}>{a.siteName}</small></td>
                  <td data-label={t('colProblem')} className="wide"><Link to={`/alerts/${a.id}`}>{problemText(a)}</Link>{latestText(a) && <small className="mono">{latestText(a)}</small>}</td>
                  <td data-label={t('colOpened')} className="num" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(a.openedAt)}</td>
                  <td data-label={t('colStatus')}><AlertStateTag a={a} /></td>
                  <td data-label={t('colAck')}>{a.ackAt ? <>{t('alertAcked', { name: a.ackByName ?? '', time: formatDateTime(a.ackAt) })}<small style={{ fontFamily: 'inherit', whiteSpace: 'normal' }}>{a.ackNote}</small></> : <span className="muted">{t('alertNotAcked')}</span>}</td>
                  <td data-label={t('colEmail')}>{emailWord(a.email)}</td>
                  <td className="actions">{!a.ackAt && can(me, 'acknowledgeAlerts', a.siteId) && <button className="btn" onClick={() => setAcking(a)} aria-label={`${t('alertAck')}: ${a.deviceName}`}>{t('alertAck')}</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {pages > 1 && (
            <div className="pager">
              <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('prev')}</button>
              <span className="num">{t('pageOf', { page, pages })}</span>
              <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('next')}</button>
            </div>
          )}
        </section>
      )}
      {acking && <AckDialog alert={acking} onClose={() => setAcking(null)} onDone={() => { setAcking(null); setFlash(t('alertAckedOk')); setReload((x) => x + 1); }} />}
    </>
  );
}
