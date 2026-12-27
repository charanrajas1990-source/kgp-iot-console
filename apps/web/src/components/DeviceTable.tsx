import { useState } from 'react';
import { Link } from 'react-router';
import { can, DEVICE_TYPES, formatDateTime, formatNumber, typePicture, type DeviceComparison, type DeviceSummary } from '@kgp/shared';
import { useMe } from '../lib/auth.tsx';
import { downloadTable } from '../lib/sheets.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading } from '../pages/manage/common.tsx';
import { Icon } from './Icon.tsx';
import { TypeName } from './Picture.tsx';

const PAGE = 25;
const typeLabel = (k: string) => DEVICE_TYPES[k]?.label ?? k;
const value = (v: number | null, r: DeviceSummary) => (v === null ? '—' : `${formatNumber(v, r.decimals)}${r.unit ? ` ${r.unit}` : ''}`);

/** Every device side by side: average, lowest, highest, uptime and alerts (scope DSH-09; the prototype's "Monitoring Report"). */
export function DeviceTable({ title, start = 7 }: { title: string; start?: 7 | 30 | 90 }) {
  const me = useMe();
  const [days, setDays] = useState<7 | 30 | 90>(start);
  const [type, setType] = useState('');
  const [page, setPage] = useState(1);
  const [failed, setFailed] = useState(false);
  const q = useLoad<DeviceComparison>(`/analytics/devices?days=${days}`);
  const all = q.data?.devices ?? [];
  const types = [...new Set(all.map((r) => r.typeKey))].sort((a, b) => typeLabel(a).localeCompare(typeLabel(b)));
  const rows = all.filter((r) => !type || r.typeKey === type);
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const at = Math.min(page, pages);
  const save = (format: 'xlsx' | 'pdf') => downloadTable({
    fileName: `kgp-devices-${days}-days`, title, subtitle: [t('anTableText', { n: days }), t('exportedOn', { when: formatDateTime(new Date().toISOString()) })],
    head: [t('colDevice'), t('colType'), t('site'), t('analyticsCompareReading'), t('anAvg'), t('anMin'), t('anMax'), t('dtUnit'), `${t('anUp')} %`, t('anAlerts')],
    rows: rows.map((r) => [r.name, typeLabel(r.typeKey), r.siteName, r.label, r.avg, r.min, r.max, r.unit, r.uptime, r.alerts]),
  }, format).then(() => setFailed(false), () => setFailed(true));
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-table">
      <div className="panel-head">
        <div><h2 id="an-table">{title}</h2><p>{t('anTableText', { n: days })}</p></div>
        <div className="toolbar no-print" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ minWidth: 190 }}><label htmlFor="mt-type">{t('filterType')}</label>
            <select id="mt-type" className="select" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}><option value="">{t('allTypes')}</option>{types.map((k) => <option key={k} value={k}>{typePicture(k)} {typeLabel(k)}</option>)}</select></div>
          <div className="seg" role="group" aria-label={title}>{([7, 30, 90] as const).map((d) => <button key={d} type="button" aria-pressed={days === d} onClick={() => setDays(d)}>{t(`days${d}` as never)}</button>)}</div>
          {can(me, 'exportReports') && <><button className="btn" disabled={!rows.length} onClick={() => void save('xlsx')}><Icon name="download" /> {t('exportExcel')}</button><button className="btn" disabled={!rows.length} onClick={() => void save('pdf')}><Icon name="download" /> {t('exportPdf')}</button></>}
        </div>
      </div>
      {failed && <p className="panel-body" role="alert">{t('downloadFailed')}</p>}
      {q.error && !q.data ? <LoadError error={q.error} onRetry={q.reload} /> : !q.data ? <Loading /> : rows.length === 0 ? <p className="panel-body muted">{t('analyticsNoData')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{title}</caption>
          <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('analyticsCompareReading')}</th><th scope="col" className="n">{t('anAvg')}</th><th scope="col" className="n">{t('anMin')}</th><th scope="col" className="n">{t('anMax')}</th><th scope="col" className="n">{t('anUp')}</th><th scope="col" className="n">{t('anAlerts')}</th></tr></thead>
          <tbody>{rows.slice((at - 1) * PAGE, at * PAGE).map((r) => (
            <tr key={r.id}><td className="primary-cell"><Link to={`/devices/${r.id}`}>{r.name}</Link><small style={{ fontFamily: 'inherit' }}><TypeName type={r.typeKey} label={typeLabel(r.typeKey)} />, {r.siteName}</small></td>
              <td data-label={t('analyticsCompareReading')}>{r.label}</td>
              <td data-label={t('anAvg')} className="n">{value(r.avg, r)}</td><td data-label={t('anMin')} className="n">{value(r.min, r)}</td><td data-label={t('anMax')} className="n">{value(r.max, r)}</td>
              <td data-label={t('anUp')} className="n">{r.uptime === null ? '—' : `${formatNumber(r.uptime, 1)} %`}</td><td data-label={t('anAlerts')} className="n">{r.alerts}</td></tr>
          ))}</tbody>
        </table>
      )}
      {pages > 1 && <div className="pager"><button className="btn" disabled={at <= 1} onClick={() => setPage(at - 1)}>{t('prev')}</button><span className="num">{t('pageOf', { page: at, pages })}</span><button className="btn" disabled={at >= pages} onClick={() => setPage(at + 1)}>{t('next')}</button></div>}
    </section>
  );
}
