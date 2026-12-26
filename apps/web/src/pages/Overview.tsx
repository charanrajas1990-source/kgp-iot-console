import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { can, DEVICE_TYPES, formatAgo, getType, type FleetResponse } from '@kgp/shared';
import { RebootMany } from '../components/RebootMany.tsx';
import { useMe } from '../lib/auth.tsx';
import { NetworkDiagram, type NetworkSite } from '../components/NetworkDiagram.tsx';
import { Icon, StateSymbol } from '../components/Icon.tsx';
import { StateTag } from '../components/StateTag.tsx';
import { api, ApiError } from '../lib/api.ts';
import { formatValue, rank, shown, type Shown } from '../lib/device.ts';
import { useLive, useNow } from '../lib/live.ts';
import { t } from '../lib/strings.ts';

const REFRESH_MS = 30_000;
const PAGE_SIZE = 50;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

export function Overview() {
  const live = useLive();
  const now = useNow(1000);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const site = params.get('site') ?? '';
  const type = params.get('type') ?? '';
  const status = params.get('status') ?? '';
  const network = params.get('network') ?? '';
  const attention = params.get('attention') === '1';
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q, 250);

  const setParam = useCallback((key: string, value: string) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (value) n.set(key, value); else n.delete(key);
      if (key !== 'page') n.delete('page');
      return n;
    }, { replace: true });
  }, [setParams]);

  useEffect(() => { if ((params.get('q') ?? '') !== dq) setParam('q', dq); }, [dq]); // eslint-disable-line react-hooks/exhaustive-deps

  const me = useMe();
  const [network_, setNetwork] = useState<NetworkSite[] | null>(null);
  const [fleet, setFleet] = useState<FleetResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const query = useMemo(() => {
    const p = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (site) p.set('site', site);
    if (type) p.set('type', type);
    if (status) p.set('status', status);
    if (network) p.set('network', network);
    if (attention) p.set('attention', '1');
    if (dq) p.set('q', dq);
    return p.toString();
  }, [site, type, status, network, attention, dq, page]);

  useEffect(() => {
    let alive = true;
    Promise.all([api<{ sites: NetworkSite[] }>('GET', '/network'), api<FleetResponse>('GET', `/fleet?${query}`)])
      .then(([n, f]) => { if (!alive) return; setNetwork(n.sites); setFleet(f); setError(null); })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? (e.status === 0 ? t('offlineNoCopy') : e.message) : t('loadFailed')); });
    return () => { alive = false; };
  }, [query, tick]);

  useEffect(() => { const id = setInterval(() => setTick((x) => x + 1), REFRESH_MS); return () => clearInterval(id); }, []);

  const all = useMemo(() => (network_ ?? []).flatMap((s) => s.stops.map((d) => shown(d, live.entries.get(d.id), now))), [network_, live.entries, now, live.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = {
    total: all.length,
    online: all.filter((s) => s.conn === 'online').length,
    offline: all.filter((s) => s.conn === 'offline').length,
    never: all.filter((s) => s.conn === 'never').length,
    breach: all.filter((s) => s.breach).length,
    wifi: all.filter((s) => s.device.network === 'WiFi').length,
    lte: all.filter((s) => s.device.network === 'LTE').length,
  };
  const needs = all.filter((s) => rank(s) < 3).length;
  const rows = (fleet?.devices ?? []).map((d) => shown(d, live.entries.get(d.id), now)).sort((a, b) => rank(a) - rank(b) || a.device.name.localeCompare(b.device.name));
  const pages = fleet ? Math.max(1, Math.ceil(fleet.total / fleet.pageSize)) : 1;
  const anyFilter = Boolean(site || type || status || network || attention || dq);

  const presentTypes = useMemo(() => [...new Set(all.map((s) => s.device.typeKey))].sort((a, b) => (DEVICE_TYPES[a]?.label ?? a).localeCompare(DEVICE_TYPES[b]?.label ?? b)), [all]);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t('overviewTitle')}</h1>
          {network_ ? (
            <p className="lede">
              {t('overviewLede', { online: counts.online, total: counts.total, sites: network_.length })}{' '}
              {needs ? <b className="state-attention">{t('overviewAttention', { n: needs })}</b> : t('overviewAllGood')}
            </p>
          ) : <div className="skeleton" style={{ width: 320, marginTop: 10 }} />}
          {/* Admins add devices from here too; the server checks the role again on save. */}
          {((me.features.deviceManagement && can(me, 'manageDevices')) || (me.features.reboot && can(me, 'control') && network_)) && (
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {me.features.deviceManagement && can(me, 'manageDevices') && <Link className="btn btn-primary" to="/manage/devices/new"><Icon name="plus" /> {t('addDevice')}</Link>}
              {me.features.reboot && can(me, 'control') && network_ && <RebootMany sites={network_.map((x) => ({ id: x.id, name: x.name }))} />}
            </div>
          )}
        </div>
        <div className="annunciator" role="group" aria-label="Fleet status">
          <div className="ann"><b className="num">{counts.online}</b><span><StateSymbol tone="online" size={10} />{t('annOnline')}</span></div>
          <div className={`ann${counts.offline ? ' is-fault' : ''}`}><b className="num">{counts.offline}</b><span><StateSymbol tone="fault" size={10} />{t('annOffline')}</span></div>
          <div className={`ann${counts.breach ? ' is-attention' : ''}`}><b className="num">{counts.breach}</b><span><StateSymbol tone="attention" size={10} />{t('annAttention')}</span></div>
          <div className="ann"><b className="num">{counts.never}</b><span><StateSymbol tone="never" size={10} />{t('annNever')}</span></div>
          <div className="ann"><b className="num">{counts.wifi}</b><span>{t('annWifi')}</span></div>
          <div className="ann"><b className="num">{counts.lte}</b><span>{t('annLte')}</span></div>
        </div>
      </div>

      {error && !network_ ? (
        <div className="panel empty" role="alert"><h3>{t('loadFailed')}</h3><p>{error}</p><p style={{ marginTop: 12 }}><button className="btn" onClick={() => setTick((x) => x + 1)}>{t('retry')}</button></p></div>
      ) : (
        <>
          {network_ ? (
            <NetworkDiagram sites={network_} entries={live.entries} now={now} selectedSite={site} onSelectSite={(id) => setParam('site', id)} />
          ) : (
            <div className="panel panel-body" aria-busy="true"><div className="skeleton" style={{ height: 180 }} /></div>
          )}

          <section className="panel" style={{ marginTop: 16 }} aria-labelledby="devices-title">
            <div className="panel-head">
              <h2 id="devices-title">{t('devicesTitle')}</h2>
              {fleet && <p className="num">{t('devicesCount', { shown: fleet.devices.length, total: fleet.total })}</p>}
            </div>
            <div className="filters" role="search">
              <div className="field field-q">
                <label htmlFor="f-q">{t('search')}</label>
                <input id="f-q" className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('searchPlaceholder')} autoComplete="off" />
              </div>
              <div className="field">
                <label htmlFor="f-type">{t('filterType')}</label>
                <select id="f-type" className="select" value={type} onChange={(e) => setParam('type', e.target.value)}>
                  <option value="">{t('allTypes')}</option>
                  {presentTypes.map((k) => <option key={k} value={k}>{getType(k)?.label ?? k}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="f-status">{t('filterStatus')}</label>
                <select id="f-status" className="select" value={status} onChange={(e) => setParam('status', e.target.value)}>
                  <option value="">{t('allStatuses')}</option>
                  <option value="online">{t('stOnline')}</option>
                  <option value="offline">{t('stOffline')}</option>
                  <option value="never">{t('stNever')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f-net">{t('filterNetwork')}</label>
                <select id="f-net" className="select" value={network} onChange={(e) => setParam('network', e.target.value)}>
                  <option value="">{t('allNetworks')}</option>
                  <option value="WiFi">{t('annWifi')}</option>
                  <option value="LTE">{t('annLte')}</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f-site">{t('filterSite')}</label>
                <select id="f-site" className="select" value={site} onChange={(e) => setParam('site', e.target.value)}>
                  <option value="">{t('allSites')}</option>
                  {(network_ ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <label className="check"><input type="checkbox" checked={attention} onChange={(e) => setParam('attention', e.target.checked ? '1' : '')} /> {t('filterAttention')}</label>
            </div>

            {!fleet ? (
              <div className="panel-body" aria-busy="true">{[0, 1, 2, 3, 4].map((i) => <div key={i} className="skeleton" style={{ margin: '12px 0' }} />)}</div>
            ) : rows.length === 0 ? (
              <div className="empty">
                <h3>{anyFilter ? t('noMatch') : t('noDevices')}</h3>
                <p>{anyFilter ? t('noMatchHint') : t('noDevicesHint')}</p>
                {anyFilter && <p style={{ marginTop: 12 }}><button className="btn" onClick={() => { setQ(''); setParams(new URLSearchParams(), { replace: true }); }}>{t('clearFilters')}</button></p>}
              </div>
            ) : (
              <DeviceTable rows={rows} now={now} onOpen={(id) => navigate(`/devices/${id}`)} />
            )}

            {fleet && pages > 1 && (
              <div className="pager">
                <button className="btn" disabled={page <= 1} onClick={() => setParam('page', String(page - 1))}>{t('prev')}</button>
                <span className="num">{t('pageOf', { page, pages })}</span>
                <button className="btn" disabled={page >= pages} onClick={() => setParam('page', String(page + 1))}>{t('next')}</button>
              </div>
            )}
          </section>
        </>
      )}
    </>
  );
}

function groupOf(s: Shown): string {
  const r = rank(s);
  if (r <= 1) return t('groupAttention');
  if (r === 2) return t('groupOffline');
  if (r === 3) return t('groupNever');
  return t('groupHealthy');
}

function DeviceTable({ rows, now, onOpen }: { rows: Shown[]; now: Date; onOpen: (id: string) => void }) {
  let last = '';
  return (
    <table className="dtable">
      <caption className="sr-only">{t('devicesTitle')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('colState')}</th>
          <th scope="col">{t('colDevice')}</th>
          <th scope="col" className="col-type">{t('colType')}</th>
          <th scope="col" className="col-site">{t('colSite')}</th>
          <th scope="col" className="col-network">{t('colNetwork')}</th>
          <th scope="col" style={{ textAlign: 'right' }}>{t('colReading')}</th>
          <th scope="col">{t('colSeen')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.flatMap((s) => {
          const g = groupOf(s);
          const out = [];
          if (g !== last) {
            last = g;
            out.push(<tr className="group" key={`g-${g}`}><td colSpan={7}>{g}</td></tr>);
          }
          const type = s.type;
          const key = s.breach?.metric ?? type?.primary ?? '';
          const v = formatValue(type, key, s.values[key]);
          const label = type?.metrics.find((m) => m.key === key)?.label ?? '';
          out.push(
            <tr className="row" key={s.device.id} onClick={() => onOpen(s.device.id)}>
              <td className="state-cell"><StateTag s={s} /></td>
              <td className="name">
                <Link to={`/devices/${s.device.id}`} onClick={(e) => e.stopPropagation()}>{s.device.name}</Link>
                {s.device.simulated && <> <span className="tag tag-sim">{t('simulated')}</span></>}
                <small>{s.device.slug}</small>
              </td>
              <td className="col-type">{type?.label ?? s.device.typeKey}</td>
              <td className="col-site">{s.device.siteName}</td>
              <td className="col-network">{s.device.network === 'WiFi' ? t('annWifi') : t('annLte')}</td>
              <td className="reading" title={label}>
                <span className="sr-only">{label}: </span>
                <b key={`${s.device.id}-${s.arrivedAt ?? 0}`} className={`num${s.arrivedAt && Date.now() - s.arrivedAt < 1500 ? ' value-flash' : ''}`}>{v.text}</b>
                {v.unit && <span className="unit">{v.unit}</span>}
              </td>
              <td className="seen">{formatAgo(s.lastSeenAt, now)}</td>
            </tr>,
          );
          return out;
        })}
      </tbody>
    </table>
  );
}
