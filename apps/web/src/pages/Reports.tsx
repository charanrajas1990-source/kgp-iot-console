import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { formatNumber, getType, istMonthKey, monthLabel, prevMonthKey, type FleetResponse, type MonthlyReport } from '@kgp/shared';
import { kwh, MonthSelect, SiteSelect } from '../components/BillingParts.tsx';
import { FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { api, ApiError, download } from '../lib/api.ts';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './manage/common.tsx';

const PAGE = 50;

export function Reports() {
  const { offline } = useOffline();
  const [params, setParams] = useSearchParams();
  const month = params.get('month') ?? prevMonthKey(istMonthKey(new Date()));
  const site = params.get('site') ?? '';
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  const [page, setPage] = useState(1);
  const [errors, setErrors] = useState<string[]>([]);
  const set = (k: 'month' | 'site', v: string) => { const p = new URLSearchParams(params); if (v) p.set(k, v); else p.delete(k); setParams(p, { replace: true }); setPage(1); };
  useEffect(() => { api<FleetResponse>('GET', '/fleet?pageSize=1').then((x) => setSites(x.sites)).catch(() => undefined); }, []);
  const qs = `month=${month}${site ? `&site=${encodeURIComponent(site)}` : ''}`;
  const q = useLoad<MonthlyReport>(`/reports/monthly?${qs}`);
  const r = q.data?.month === month && (q.data.siteId ?? '') === site ? q.data : null;
  const pages = r ? Math.max(1, Math.ceil(r.rows.length / PAGE)) : 1;
  const rows = r?.rows.slice((page - 1) * PAGE, page * PAGE) ?? [];

  return (
    <>
      <PageHead title={t('reportsTitle')} lede={t('reportsLede')} actions={
        <button className="btn" disabled={!r || offline} onClick={() => { setErrors([]); download(`/reports/monthly.csv?${qs}`, `kgp-monthly-report-${month}.csv`).catch((e) => setErrors(e instanceof ApiError ? e.all : [t('loadFailed')])); }}>
          <Icon name="download" /> {t('reportsDownload')}
        </button>
      } />
      <FormErrors errors={errors} />
      <div className="toolbar" style={{ marginBottom: 16, alignItems: 'flex-end' }}>
        <MonthSelect id="rp-month" value={month} onChange={(m) => set('month', m)} />
        {sites.length > 1 && <SiteSelect id="rp-site" value={site} sites={sites} onChange={(s) => set('site', s)} all />}
      </div>
      {q.error && !r ? <LoadError error={q.error} onRetry={q.reload} /> : !r ? <Loading /> : r.rows.length === 0 ? (
        <div className="panel empty"><h3>{t('reportsEmpty')}</h3></div>
      ) : (
        <section className="panel" aria-labelledby="rp-t">
          <div className="panel-head"><h2 id="rp-t">{monthLabel(month)}</h2><p>{t('completenessHint')}</p></div>
          <table className="ltable">
            <caption className="sr-only">{t('reportsTitle')}, {monthLabel(month)}</caption>
            <thead><tr>
              <th scope="col">{t('colDevice')}</th><th scope="col" className="n">{t('colMessages')}</th><th scope="col" className="n">{t('colCompleteness')}</th>
              <th scope="col" className="n">{t('colAlerts')}</th><th scope="col">{t('colMainReading')}</th><th scope="col" className="n">{t('colEnergy')}</th>
            </tr></thead>
            <tbody>
              {rows.map((x) => {
                const type = getType(x.typeKey);
                const m = x.metric && type?.metrics.find((k) => k.key === x.metric!.key);
                const d = m && m.kind === 'number' ? m.decimals : 1;
                const unit = m && m.kind === 'number' && m.unit ? ` ${m.unit}` : '';
                return (
                  <tr key={x.deviceId}>
                    <td className="primary-cell"><Link to={`/devices/${x.deviceId}`}>{x.deviceName}</Link><small>{type?.label ?? x.typeKey} · {x.siteName} · {x.network}</small></td>
                    <td data-label={t('colMessages')} className="n">{formatNumber(x.messages)}<small>/ {formatNumber(x.expected)}</small></td>
                    <td data-label={t('colCompleteness')} className="n">{x.expected ? `${formatNumber(x.completenessPct, 1)} %` : '—'}</td>
                    <td data-label={t('colAlerts')} className="n">{formatNumber(x.alerts)}</td>
                    <td data-label={t('colMainReading')} className="num">
                      {x.metric && m ? <>{m.label}<small>{formatNumber(x.metric.min, d)} / {formatNumber(x.metric.avg, d)} / {formatNumber(x.metric.max, d)}{unit}</small></> : '—'}
                    </td>
                    <td data-label={t('colEnergy')} className="n">
                      {x.energy ? <>{kwh(x.energy.usageWh)}{x.energy.role === 'generation' && <small>{t('energyGeneration')}</small>}{x.energy.flags.length > 0 && <small className="flag-text"><span aria-hidden="true">! </span>{t('energyFlagged')}</small>}</> : '—'}
                    </td>
                  </tr>
                );
              })}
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
    </>
  );
}

