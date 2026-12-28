import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { can, DEVICE_TYPES, formatAgo, getType, type FleetResponse } from '@kgp/shared';
import { RebootMany } from '../components/RebootMany.tsx';
import { useMe } from '../lib/auth.tsx';
import { TypeChips } from '../components/TypeChips.tsx';
import type { NetworkSite } from '../lib/fleet.ts';
import { Icon, StateSymbol } from '../components/Icon.tsx';
import { Skyline } from '../components/Skyline.tsx';
import { BuildTown } from '../components/BuildTown.tsx';
import { DeviceCard } from '../components/DeviceCard.tsx';
import { api, ApiError } from '../lib/api.ts';
import { formatValue, rank, shown, type Shown } from '../lib/device.ts';
import { StateTag } from '../components/StateTag.tsx';
import { TypeName } from '../components/Picture.tsx';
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
  const [params, setParams] = useSearchParams();
  const site = params.get('site') ?? '';
  const type = params.get('type') ?? '';
  const status = params.get('status') ?? '';
  const network = params.get('network') ?? '';
  const attention = params.get('attention') === '1';
  const mode = params.get('mode') ?? '';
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

  // The search button in the top bar brings people here.
  const find = (useLocation().state as { find?: number } | null)?.find;
  const [asList, setAsList] = useState(() => { try { return localStorage.getItem('kgp-view') === 'list'; } catch { return false; } });
  const view = (list: boolean) => { setAsList(list); try { localStorage.setItem('kgp-view', list ? 'list' : 'boxes'); } catch { /* private window */ } };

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
    if (mode) p.set('mode', mode);
    if (dq) p.set('q', dq);
    return p.toString();
  }, [site, type, status, network, attention, mode, dq, page]);

  useEffect(() => {
    let alive = true;
    Promise.all([api<{ sites: NetworkSite[] }>('GET', '/network'), api<FleetResponse>('GET', `/fleet?${query}`)])
      .then(([n, f]) => { if (!alive) return; setNetwork(n.sites); setFleet(f); setError(null); })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? (e.status === 0 ? t('offlineNoCopy') : e.message) : t('loadFailed')); });
    return () => { alive = false; };
  }, [query, tick]);

  useEffect(() => { const id = setInterval(() => setTick((x) => x + 1), REFRESH_MS); return () => clearInterval(id); }, []);

  const ready = Boolean(network_);
  useEffect(() => { if (find && ready) { const q = document.getElementById('f-q'); q?.scrollIntoView({ block: 'center' }); q?.focus({ preventScroll: true }); } }, [find, ready]);

  const all = useMemo(() => (network_ ?? []).flatMap((s) => s.stops.map((d) => shown(d, live.entries.get(d.id), now))), [network_, live.entries, now, live.getVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = {
    total: all.length,
    online: all.filter((s) => s.conn === 'online').length,
    offline: all.filter((s) => s.conn === 'offline').length,
    never: all.filter((s) => s.conn === 'never').length,
    wifi: all.filter((s) => s.device.network === 'WiFi').length,
    lte: all.filter((s) => s.device.network === 'LTE').length,
  };
  const needs = all.filter((s) => rank(s) < 3).length;
  const pct = (n: number) => (all.length ? Math.round((n / all.length) * 100) : 0);
  const well = all.filter((s) => rank(s) === 4).length;
  const rows = (fleet?.devices ?? []).map((d) => shown(d, live.entries.get(d.id), now)).sort((a, b) => rank(a) - rank(b) || a.device.name.localeCompare(b.device.name));
  const pages = fleet ? Math.max(1, Math.ceil(fleet.total / fleet.pageSize)) : 1;
  const anyFilter = Boolean(site || type || status || network || attention || mode || dq);

  const presentTypes = useMemo(() => [...new Set(all.map((s) => s.device.typeKey))].sort((a, b) => (DEVICE_TYPES[a]?.label ?? a).localeCompare(DEVICE_TYPES[b]?.label ?? b)), [all]);

  // Before the first device there is nothing to count, filter or draw: the page helps to begin instead.
  const isNew = Boolean(network_) && all.length === 0;

  return (
    <>
      <div className={`page-head overview-head${isNew ? ' is-new' : ''}`}>
        <div>
          <h1>{t('overviewTitle')}</h1>
          {!isNew && <p className="head-sub">{t('overviewSub')}</p>}
          {isNew ? <p className="lede">{t(me.features.deviceManagement && can(me, 'manageDevices') ? 'buildLede' : 'buildLedeViewer')}</p> : network_ ? (
            <p className="lede">
              {t('overviewLede', { online: counts.online, total: counts.total, sites: network_.length })}{' '}
              {needs ? <b className="state-attention">{t('overviewAttention', { n: needs })}</b> : t('overviewAllGood')}
            </p>
          ) : <div className="skeleton" style={{ width: 320, marginTop: 10 }} />}
        </div>
        {/* Admins add devices from here too; the server checks the role again on save. */}
        {!isNew && (
          <div className="head-actions">
            {me.features.deviceManagement && can(me, 'manageDevices') && <Link className="btn btn-primary" to="/manage/devices/new"><Icon name="plus" /> {t('addDevice')}</Link>}
            {me.features.reboot && can(me, 'bulkCommands') && network_ && <RebootMany sites={network_.map((x) => ({ id: x.id, name: x.name }))} />}
            <button className="btn" type="button" onClick={() => setTick((x) => x + 1)}><Icon name="refresh" /> {t('refresh')}</button>
          </div>
        )}
        {isNew && <Skyline />}
      </div>

      {!isNew && network_ && (
        <div role="group" aria-label="Fleet status">
          <div className="stats">
            <div className="ann"><span>{t('annTotal')}</span><b className="num">{counts.total}</b><small>{counts.never ? t('statNever', { n: counts.never }) : ' '}</small></div>
            <div className="ann is-online"><span><StateSymbol tone="online" size={11} />{t('annOnline')}</span><b className="num">{counts.online}</b><small>{t('statOnline', { pct: pct(counts.online) })}</small></div>
            <div className={`ann${counts.offline ? ' is-fault' : ''}`}><span><StateSymbol tone="fault" size={11} />{t('annOffline')}</span><b className="num">{counts.offline}</b><small>{t('statOffline')}</small></div>
            <div className={`ann${needs ? ' is-attention' : ''}`}><span><StateSymbol tone="attention" size={11} />{t('annNeeds')}</span><b className="num">{needs}</b><small>{t('statNeeds')}</small></div>
            <div className="ann is-score"><span>{t('statHealth')}</span><b className="num">{pct(well)}%</b><small>{t('statHealthSub')}</small></div>
          </div>
          <div className="stats-more">
            <div className="ann"><b className="num">{presentTypes.length}</b> <span>{t('annTypes')}</span></div>
            <div className="ann"><b className="num">{counts.wifi}</b> <span>{t('annWifi')}</span></div>
            <div className="ann"><b className="num">{counts.lte}</b> <span>{t('annLte')}</span></div>
          </div>
        </div>
      )}

      {error && !network_ ? (
        <div className="panel empty" role="alert"><h3>{t('loadFailed')}</h3><p>{error}</p><p style={{ marginTop: 12 }}><button className="btn" onClick={() => setTick((x) => x + 1)}>{t('retry')}</button></p></div>
      ) : isNew ? <BuildTown sites={fleet?.sites.length ?? network_?.length ?? 0} /> : (
        <>
          {network_ ? (
            <TypeChips all={all} type={type} onType={(k) => setParam('type', k)} />
          ) : (
            <div className="panel panel-body" aria-busy="true"><div className="skeleton" style={{ height: 180 }} /></div>
          )}

          <section className="panel devices-panel" aria-labelledby="devices-title">
            <div className="panel-head">
              <h2 id="devices-title">{t('devicesTitle')}</h2>
              <div className="toolbar">
                {fleet && <p className="num">{t('devicesCount', { shown: fleet.devices.length, total: fleet.total })}</p>}
                <div className="seg view-seg" role="group" aria-label={t('viewAs')}>
                  <button type="button" aria-pressed={!asList} onClick={() => view(false)}><Icon name="overview" /> {t('viewBoxes')}</button>
                  <button type="button" aria-pressed={asList} onClick={() => view(true)}><Icon name="list" /> {t('viewList')}</button>
                </div>
              </div>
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
                <label htmlFor="f-mode">{t('filterMode')}</label>
                <select id="f-mode" className="select" value={mode} onChange={(e) => setParam('mode', e.target.value)}>
                  <option value="">{t('allModes')}</option>
                  <option value="auto">{t('modeAuto')}</option>
                  <option value="on">{t('modeOn')}</option>
                  <option value="off">{t('modeOff')}</option>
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
              asList ? <DeviceRows rows={rows} now={now} /> : <DeviceCards rows={rows} now={now} />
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

/** The same devices one under the other. On a phone the rows become boxes again. */
function DeviceRows({ rows, now }: { rows: Shown[]; now: Date }) {
  return (
    <div className="panel">
      <table className="ltable">
        <caption className="sr-only">{t('devicesTitle')}</caption>
        <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('colType')}</th><th scope="col">{t('site')}</th><th scope="col">{t('filterStatus')}</th><th scope="col">{t('analyticsCompareReading')}</th><th scope="col">{t('colLastSeen')}</th></tr></thead>
        <tbody>
          {rows.map((s) => {
            const m = s.type?.metrics.find((x) => x.key === s.type!.primary);
            const v = m && formatValue(s.type, m.key, s.values[m.key]);
            return (
              <tr key={s.device.id}>
                <td className="primary-cell"><Link to={`/devices/${s.device.id}`}>{s.device.name}</Link></td>
                <td data-label={t('colType')}><TypeName type={s.device.typeKey} label={s.type?.label ?? s.device.typeKey} /></td>
                <td data-label={t('site')}>{s.device.siteName}</td>
                <td data-label={t('filterStatus')}><StateTag s={s} /></td>
                <td data-label={t('analyticsCompareReading')} className="num">{m && v ? `${m.label}: ${v.text}${v.unit ? ` ${v.unit}` : ''}` : '—'}</td>
                <td data-label={t('colLastSeen')} className="num">{s.lastSeenAt ? formatAgo(s.lastSeenAt, now) : '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DeviceCards({ rows, now }: { rows: Shown[]; now: Date }) {
  // Cards in groups, problems first (the rows arrive ranked). Each card: type icon, name, site and type,
  // state, the main reading large, up to four more readings, network, last seen and a Details link.
  const groups: { name: string; items: Shown[] }[] = [];
  for (const s of rows) {
    const g = groupOf(s);
    if (groups.at(-1)?.name !== g) groups.push({ name: g, items: [] });
    groups.at(-1)!.items.push(s);
  }
  return (
    <div className="dcards-wrap">
      {groups.map((g) => (
        <section key={g.name} className="dgroup" aria-label={g.name}>
          <h3 className="dgroup-title">{g.name} <span className="num">({g.items.length})</span></h3>
          <ul className="dcards">
            {g.items.map((s) => <DeviceCard key={s.device.id} s={s} now={now} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}
