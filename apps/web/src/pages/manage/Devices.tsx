import { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { can, DEVICE_TYPES, formatAgo, formatDateTime, getType, type ApprovalDto, type CommandDto, type DeviceAdmin, type DeviceFile } from '@kgp/shared';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { TypeName } from '../../components/Picture.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { downloadTable, type TableFormat } from '../../lib/sheets.ts';
import { useNow } from '../../lib/live.ts';
import { useApprovalSent } from '../../lib/approvals.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { RebootMany } from '../../components/RebootMany.tsx';
import { StateTag } from '../../components/StateTag.tsx';
import { useMe } from '../../lib/auth.tsx';
import { useAllDevices } from '../../lib/fleet.ts';
import { formatValue, modeWord } from '../../lib/device.ts';
import { Flash, LoadError, Loading, PageHead } from './common.tsx';
import { DEVICE_COLUMNS, deviceRowCells } from './ImportDevices.tsx';


const PAGE = 50;

export function ManageDevices() {
  const { data, error, reload } = useLoad<{ devices: DeviceAdmin[] }>('/manage/devices');
  const flash = (useLocation().state as { flash?: string } | null)?.flash;
  const now = useNow(30_000);
  const [q, setQ] = useState('');
  const [site, setSite] = useState('');
  const [type, setType] = useState('');
  const [network, setNetwork] = useState('');
  const [mode, setMode] = useState('');
  const [status, setStatus] = useState('');
  const [archived, setArchived] = useState(false);
  const [page, setPage] = useState(1);
  const [exportError, setExportError] = useState('');
  const [deleting, setDeleting] = useState<DeviceAdmin | null>(null);
  const [rebooting, setRebooting] = useState<DeviceAdmin | null>(null);
  const me = useMe();
  // The live picture of the same devices: state and main reading.
  const liveAll = useAllDevices();
  const byId = useMemo(() => new Map((liveAll ?? []).map((s) => [s.device.id, s])), [liveAll]);
  const seen = (id: string) => byId.get(id);
  const mainReading = (id: string) => { const s = byId.get(id); const v = s?.type && formatValue(s.type, s.type.primary, s.values[s.type.primary]); return v ? `${v.text}${v.unit ? ` ${v.unit}` : ''}` : '—'; };
  const [done, setDone] = useState('');
  const sent = useApprovalSent();

  const all = data?.devices ?? [];
  const sites = useMemo(() => [...new Map(all.map((d) => [d.siteId, d.siteName])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [all]);
  const types = useMemo(() => [...new Set(all.map((d) => d.typeKey))].sort((a, b) => (DEVICE_TYPES[a]?.label ?? a).localeCompare(DEVICE_TYPES[b]?.label ?? b)), [all]);
  const needle = q.trim().toLowerCase();
  const rows = all
    .filter((d) => archived || !d.archivedAt)
    .filter((d) => !site || d.siteId === site)
    .filter((d) => !type || d.typeKey === type)
    .filter((d) => !network || d.network === network)
    .filter((d) => !mode || (getType(d.typeKey)?.controllable && (d.mode ?? 'auto') === mode))
    .filter((d) => !status || (status === 'never' ? !d.lastSeenAt : !d.archivedAt && seen(d.id)?.conn === status))
    .filter((d) => !needle || d.name.toLowerCase().includes(needle) || d.slug.includes(needle) || (d.vendor ?? '').toLowerCase().includes(needle));
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  const shown = rows.slice((Math.min(page, pages) - 1) * PAGE, Math.min(page, pages) * PAGE);
  const archivedCount = all.filter((d) => d.archivedAt).length;

  // The server writes the export to the audit log; the browser turns it into the chosen file.
  const doExport = async (format: TableFormat) => {
    setExportError('');
    try {
      const file = await api<DeviceFile>('GET', `/manage/devices/export?archived=${archived ? 1 : 0}`);
      await downloadTable({
        fileName: `kgp-devices-${new Date().toISOString().slice(0, 10)}`, title: t('devicesManageTitle'),
        subtitle: [t('exportedOn', { when: formatDateTime(new Date().toISOString()) })], head: DEVICE_COLUMNS, rows: file.devices.map(deviceRowCells),
      }, format);
    } catch (e) { setExportError(e instanceof ApiError ? e.message : t('downloadFailed')); }
  };

  return (
    <>
      <PageHead
        title={t('devicesManageTitle')} lede={t('devicesManageLede')}
        actions={<>
          <Link className="btn btn-primary" to="/manage/devices/new"><Icon name="plus" /> {t('addDevice')}</Link>
          <Link className="btn" to="/manage/devices/import"><Icon name="upload" /> {t('importDevices')}</Link>
          {me.features.reboot && can(me, 'bulkCommands') && <RebootMany sites={sites.map(([id, name]) => ({ id, name }))} />}
          <button className="btn" onClick={() => void doExport('xlsx')} disabled={!data || all.length === 0}><Icon name="download" /> {t('exportExcel')}</button>
          <button className="btn" onClick={() => void doExport('csv')} disabled={!data || all.length === 0}><Icon name="download" /> {t('exportCsv')}</button>
        </>}
      />
      <Flash text={done || flash} />
      {exportError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{exportError}</div>}
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <section className="panel" aria-labelledby="dev-list">
          <h2 id="dev-list" className="sr-only">{t('devicesManageTitle')}</h2>
          <div className="filters" role="search" style={{ gridTemplateColumns: 'minmax(200px, 2fr) repeat(5, minmax(130px, 1fr)) auto' }}>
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
            <div className="field">
              <label htmlFor="m-net">{t('filterNetwork')}</label>
              <select id="m-net" className="select" value={network} onChange={(e) => { setNetwork(e.target.value); setPage(1); }}>
                <option value="">{t('allNetworks')}</option><option value="WiFi">{t('annWifi')}</option><option value="LTE">{t('annLte')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-mode">{t('filterMode')}</label>
              <select id="m-mode" className="select" value={mode} onChange={(e) => { setMode(e.target.value); setPage(1); }}>
                <option value="">{t('allModes')}</option><option value="auto">{t('modeAuto')}</option><option value="on">{t('modeOn')}</option><option value="off">{t('modeOff')}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="m-st">{t('filterStatus')}</label>
              <select id="m-st" className="select" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
                <option value="">{t('allStatuses')}</option><option value="online">{t('stOnline')}</option><option value="offline">{t('stOffline')}</option><option value="never">{t('stNever')}</option>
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
                <th scope="col">{t('colNetwork')}</th><th scope="col">{t('colMode')}</th><th scope="col">{t('colFirmware')}</th><th scope="col">{t('colNowReading')}</th><th scope="col" className="n">{t('colInterval')}</th>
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
                    <td data-label={t('colType')}><TypeName type={d.typeKey} label={getType(d.typeKey)?.label ?? d.typeKey} /></td>
                    <td data-label={t('colSite')}>{d.siteName}</td>
                    <td data-label={t('colNetwork')}>{d.network === 'WiFi' ? t('annWifi') : t('annLte')}</td>
                    <td data-label={t('colMode')}>{getType(d.typeKey)?.controllable ? <>{modeWord(d.mode)}{(d.mode ?? 'auto') === 'auto' && seen(d.id)?.device.scheduleText && <small>{seen(d.id)!.device.scheduleText}</small>}</> : <span className="muted">—</span>}</td>
                    <td data-label={t('colFirmware')} className="mono">{d.info?.firmware ?? <span className="muted">—</span>}{d.info?.updateTo && <small>{t('upAvailable', { v: d.info.updateTo })}</small>}</td>
                    <td data-label={t('colNowReading')} className="num">{mainReading(d.id)}</td>
                    <td data-label={t('colInterval')} className="n">{t('seconds', { n: d.expectedIntervalSec })}</td>
                    <td data-label={t('colStatus')}>
                      {d.archivedAt
                        ? <span title={formatDateTime(d.archivedAt)}>{t('statusArchived')}</span>
                        : <>{seen(d.id) ? <StateTag s={seen(d.id)!} /> : t('statusActive')}<small className="mono">{d.lastSeenAt ? formatAgo(d.lastSeenAt, now) : t('stNever')}</small></>}
                    </td>
                    <td className="actions">
                      {!d.archivedAt && d.capabilities.reboot && me.features.reboot && can(me, 'reboot') && <button className="btn" disabled={seen(d.id)?.conn !== 'online'} title={seen(d.id)?.conn === 'online' ? undefined : t('rebootNeedsOnline')} onClick={() => setRebooting(d)} aria-label={`${t('rebootOne')}: ${d.name}`}><Icon name="refresh" size={16} /> {t('rebootOne')}</button>}
                      <Link className="btn" to={`/manage/devices/${d.id}/edit`} aria-label={`${t('edit')} ${d.name}`}>{t('edit')}</Link>
                      {d.deletable && <button className="btn" onClick={() => setDeleting(d)} aria-label={`${t('deleteDevice')}: ${d.name}`}>{t('deleteDevice')}</button>}
                    </td>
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
      <ConfirmDialog open={Boolean(rebooting)} title={t('sendTitle', { label: t('rebootOne'), name: rebooting?.name ?? '' })} action={t('rebootOne')}
        body={<p style={{ margin: 0 }}>{t('rebootOneBody')}</p>} onClose={() => setRebooting(null)}
        onConfirm={async (c) => {
          const r = await api<{ command: CommandDto }>('POST', `/devices/${rebooting!.id}/commands`, { action: 'reboot', reason: c.reason, password: c.password });
          setDone(r.command.status === 'failed' ? `${rebooting!.name}: ${r.command.detail ?? t('cmdFailed')}` : t('rebootOneSent', { name: rebooting!.name }));
          setRebooting(null);
        }} />
      <ConfirmDialog open={Boolean(deleting)} danger title={t('deleteTitle', { name: deleting?.name ?? '' })} action={t('deleteDevice')}
        body={<p style={{ margin: 0 }}>{t('deleteBody', { id: deleting?.slug ?? '' })}</p>}
        onClose={() => setDeleting(null)}
        onConfirm={async (c) => {
          if (sent(await api<{ approval?: ApprovalDto }>('POST', `/manage/devices/${deleting!.id}/delete`, c))) return;
          setDone(t('deleteDone', { name: deleting!.name }));
          setDeleting(null);
          reload();
        }} />
    </>
  );
}
