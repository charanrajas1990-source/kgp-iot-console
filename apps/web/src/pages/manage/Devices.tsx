import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { DEVICE_TYPES, formatAgo, formatDateTime, getType, type DeviceAdmin } from '@kgp/shared';
import { Icon } from '../../components/Icon.tsx';
import { ApiError, download } from '../../lib/api.ts';
import { useNow } from '../../lib/live.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './common.tsx';

const PAGE = 50;

export function ManageDevices() {
  const { data, error, reload } = useLoad<{ devices: DeviceAdmin[] }>('/manage/devices');
  const flash = (useLocation().state as { flash?: string } | null)?.flash;
  const now = useNow(30_000);
  const [q, setQ] = useState('');
  const [site, setSite] = useState('');
  const [type, setType] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [exportError, setExportError] = useState('');

  const all = data?.devices ?? [];
  const sites = useMemo(() => [...new Map(all.map((d) => [d.siteId, d.siteName])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [all]);
  const types = useMemo(() => [...new Set(all.map((d) => d.typeKey))].sort((a, b) => (DEVICE_TYPES[a]?.label ?? a).localeCompare(DEVICE_TYPES[b]?.label ?? b)), [all]);
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((d) => archived || !d.archivedAt)
    .filter((d) => !site || d.siteId === site)
    .filter((d) => !type || d.typeKey === type)
    .filter((d) => !needle || d.name.toLowerCase().includes(needle) || d.slug.includes(needle) || (d.vendor ?? '').toLowerCase().includes(needle));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const archivedCount = all.filter((d) => d.archivedAt).length;

  const doExport = async () => {
    setExportError('');
    try { await download(`/manage/devices/export?archived=${archived ? 1 : 0}`, 'kgp-devices.json'); } catch (e) { setExportError(e instanceof ApiError ? e.message : t('downloadFailed')); }
  };

  return (
    <>
      <PageHead
        title={t('devicesManageTitle')} lede={t('devicesManageLede')}
        actions={<>
          <Link className="btn btn-primary" to="/manage/devices/new"><Icon name="plus" /> {t('addDevice')}</Link>
          <Link className="btn" to="/manage/devices/import"><Icon name="upload" /> {t('importDevices')}</Link>
          <button className="btn" onClick={() => void doExport()} disabled={!data || all.length === 0}><Icon name="download" /> {t('exportDevices')}</button>
        </>}
      />
      <Flash text={flash} />
      {exportError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{exportError}</div>}
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <section className="panel" aria-labelledby="dev-list">
          <h2 id="dev-list" className="sr-only">{t('devicesManageTitle')}</h2>
          <div className="filters" role="search" style={{ gridTemplateColumns: 'minmax(200px, 2fr) repeat(2, minmax(150px, 1fr)) auto' }}>
            <div className="field">
              <label htmlFor="m-q">{t('search')}</label>
              <input id="m-q" className="input" type="search" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Name, ID or vendor" autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="m-site">{t('filterSite')}</label>
              <select id="m-site" className="select" value={site} onChange={(e) => { setSite(e.target.value); setPage(1); }}>
                <option value="">{t('allSites')}</option>
                {sites.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-type">{t('filterType')}</label>
              <select id="m-type" className="select" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }}>
                <option value="">{t('allTypes')}</option>
                {types.map((k) => <option key={k} value={k}>{getType(k)?.label ?? k}</option>)}
              </select>
            </div>
            <label className="check"><input type="checkbox" checked={archived} onChange={(e) => { setArchived(e.target.checked); setPage(1); }} /> {t('showArchived')}{archivedCount ? ` (${archivedCount})` : ''}</label>
          </div>
          {rows.length === 0 ? (
            <div className="empty">
              <h3>{all.length ? t('noMatch') : t('noManagedDevices')}</h3>
              <p>{all.length ? t('noMatchHint') : t('noManagedDevicesHint')}</p>
            </div>
          ) : (
            <table className="ltable">
              <caption className="sr-only">{t('devicesManageTitle')}, {rows.length}</caption>
              <thead><tr>
                <th scope="col">{t('colDevice')}</th><th scope="col">{t('colType')}</th><th scope="col">{t('colSite')}</th>
                <th scope="col">{t('colNetwork')}</th><th scope="col" className="n">{t('colInterval')}</th><th scope="col">{t('colCommands')}</th>
                <th scope="col">{t('colStatus')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th>
              </tr></thead>
              <tbody>
                {shown.map((d) => (
                  <tr key={d.id} className={d.archivedAt ? 'is-muted' : ''}>
                    <td className="primary-cell">
                      {d.archivedAt ? <b>{d.name}</b> : <Link to={`/devices/${d.id}`}>{d.name}</Link>}
                      {d.simulated && <> <span className="tag tag-sim">{t('simulated')}</span></>}
                      <small>{d.slug}</small>
                    </td>
                    <td data-label={t('colType')}>{getType(d.typeKey)?.label ?? d.typeKey}</td>
                    <td data-label={t('colSite')}>{d.siteName}</td>
                    <td data-label={t('colNetwork')}>{d.network === 'WiFi' ? t('annWifi') : t('annLte')}</td>
                    <td data-label={t('colInterval')} className="n">{t('seconds', { n: d.expectedIntervalSec })}</td>
                    <td data-label={t('colCommands')}>{getType(d.typeKey)?.controllable === false ? <span className="muted">{t('monitoringShort')}</span> : d.commandMode === 'json' ? t('cmdJson') : t('cmdLegacy')}</td>
                    <td data-label={t('colStatus')}>
                      {d.archivedAt
                        ? <span title={formatDateTime(d.archivedAt)}>{t('statusArchived')}</span>
                        : <>{t('statusActive')}<small className="mono">{d.lastSeenAt ? formatAgo(d.lastSeenAt, now) : t('stNever')}</small></>}
                    </td>
                    <td className="actions"><Link className="btn" to={`/manage/devices/${d.id}/edit`} aria-label={`${t('edit')} ${d.name}`}>{t('edit')}</Link></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {pages > 1 && (
            <div className="pager">
              <button className="btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('prev')}</button>
              <span className="num">{t('pageOf', { page: Math.min(page, pages), pages })}</span>
              <button className="btn" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('next')}</button>
            </div>
          )}
        </section>
      )}
    </>
  );
}
