import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { DEVICE_TYPES, formatNumber, typePicture, type DailySeries, type DeviceComparison, type ReadingsResponse, type FleetDevice, type FleetMix, type FleetResponse } from '@kgp/shared';
import { SiteSelect } from '../components/BillingParts.tsx';
import { DailyChart } from '../components/DailyChart.tsx';
import { HistoryChart } from '../components/HistoryChart.tsx';
import { StateSymbol } from '../components/Icon.tsx';
import { TypeName, TypePicture } from '../components/Picture.tsx';
import { PowerFlow } from '../components/PowerFlow.tsx';
import { StatRow } from '../components/StatRow.tsx';
import { api } from '../lib/api.ts';
import { formatValue, rank, type Shown } from '../lib/device.ts';
import { useAllDevices } from '../lib/fleet.ts';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './manage/common.tsx';

type Days = 7 | 30 | 90;
const theme = () => document.documentElement.dataset.theme ?? 'light';

function DaysSeg({ value, onChange, label }: { value: Days; onChange: (d: Days) => void; label: string }) {
  return (
    <div className="seg" role="group" aria-label={label}>
      {([7, 30, 90] as const).map((d) => <button key={d} type="button" aria-pressed={value === d} onClick={() => onChange(d)}>{t(`days${d}` as never)}</button>)}
    </div>
  );
}

export function Analytics() {
  const [sites, setSites] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { api<FleetResponse>('GET', '/fleet?pageSize=1').then((r) => setSites(r.sites)).catch(() => undefined); }, []);
  const all = useAllDevices();
  const [days, setDays] = useState<Days>(7);
  const table = useLoad<DeviceComparison>(`/analytics/devices?days=${days}`);
  return (
    <>
      <PageHead title={t('analyticsTitle')} lede={t('analyticsLede')} />
      <Summary all={all} table={table.data} />
      <TrendPanel all={all} />
      <PowerFlow all={all ?? []} />
      <MixPanel />
      <TypesPanel all={all ?? []} />
      <EnergyPanel sites={sites} />
      <TablePanel table={table.data} days={days} setDays={setDays} />
      <ComparePanel />
    </>
  );
}

function Summary({ all, table }: { all: Shown[] | null; table: DeviceComparison | null }) {
  if (!all) return <Loading />;
  const online = all.filter((s) => s.conn === 'online').length;
  return (
    <StatRow label={t('analyticsTitle')} items={[
      { picture: '⏱️', label: t('anUptime'), value: table?.averageUptime === undefined || table.averageUptime === null ? '—' : `${formatNumber(table.averageUptime, 1)} %` },
      { picture: '📡', label: t('annOnlineOf'), value: `${online} / ${all.length}` },
      { picture: '🧩', label: t('annTypes'), value: new Set(all.map((s) => s.device.typeKey)).size },
      { picture: '⚠️', label: t('annNeeds'), value: all.filter((s) => rank(s) < 3).length },
    ]} />
  );
}

/** One device's main reading over the last day. */
function TrendPanel({ all }: { all: Shown[] | null }) {
  const [id, setId] = useState('');
  const list = useMemo(() => [...(all ?? [])].sort((a, b) => a.device.name.localeCompare(b.device.name)), [all]);
  const s = list.find((x) => x.device.id === id) ?? list.find((x) => x.conn === 'online') ?? list[0];
  const m = s?.type?.metrics.find((x) => x.key === s.type!.primary);
  const [span] = useState(() => { const to = Date.now(); return { from: new Date(to - 86_400_000).toISOString(), to: new Date(to).toISOString() }; });
  const q = useLoad<ReadingsResponse>(s && m ? `/devices/${s.device.id}/readings?metric=${m.key}&from=${span.from}&to=${span.to}` : null);
  if (!s || !m) return null;
  const v = formatValue(s.type, m.key, s.values[m.key]);
  return (
    <section className="panel" aria-labelledby="an-trend">
      <div className="panel-head">
        <h2 id="an-trend">{t('anSelected')}</h2>
        <div className="field" style={{ minWidth: 260 }}>
          <label htmlFor="an-dev">{t('anDevice')}</label>
          <select id="an-dev" className="select" value={s.device.id} onChange={(e) => setId(e.target.value)}>{list.map((x) => <option key={x.device.id} value={x.device.id}>{typePicture(x.device.typeKey)} {x.device.name}</option>)}</select>
        </div>
      </div>
      <div className="panel-body">
        <p className="trend-now"><TypePicture type={s.device.typeKey} /> <span>{m.label}<b className="num">{v.text}{v.unit && ` ${v.unit}`}</b></span></p>
        {q.error && !q.data ? <LoadError error={q.error} onRetry={q.reload} /> : !q.data ? <div className="skeleton" style={{ height: 220 }} /> : q.data.points.length === 0 ? <p className="muted">{t('historyEmpty')}</p>
          : <><h3>{t('anTrend', { metric: m.label })}</h3><div className="chart-box"><HistoryChart points={q.data.points} from={q.data.from} to={q.data.to} unit={m.unit} decimals={m.decimals} {...(s.type?.limit?.metric === m.key ? { limit: s.type.limit } : {})} label={m.label} theme={theme()} /></div></>}
      </div>
    </section>
  );
}

/** Fleet by type, and online against offline for each (scope DSH-08). */
function TypesPanel({ all }: { all: Shown[] }) {
  const by = new Map<string, Record<'online' | 'offline' | 'never', number>>();
  for (const s of all) { const x = by.get(s.device.typeKey) ?? { online: 0, offline: 0, never: 0 }; x[s.conn]++; by.set(s.device.typeKey, x); }
  const rows = [...by].map(([k, c]) => ({ k, label: DEVICE_TYPES[k]?.label ?? k, ...c, n: c.online + c.offline + c.never })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label));
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return null;
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-types">
      <div className="panel-head"><h2 id="an-types">{t('anByType')}</h2><p>{t('anByTypeText')}</p></div>
      <ul className="type-bars panel-body">{rows.map((r) => {
        const words = `${t('stOnline')} ${r.online}, ${t('stOffline')} ${r.offline}, ${t('stNever')} ${r.never}`;
        return (
          <li key={r.k} title={words}><TypeName type={r.k} label={r.label} />
            <span className="mix-bar" aria-hidden style={{ width: `${(r.n / max) * 100}%` }}>{r.online > 0 && <span className="mix-online" style={{ flexGrow: r.online }} />}{r.offline > 0 && <span className="mix-offline" style={{ flexGrow: r.offline }} />}{r.never > 0 && <span className="mix-never" style={{ flexGrow: r.never }} />}</span>
            <b className="num" aria-hidden>{r.online} / {r.n}</b><span className="sr-only">{words}</span></li>
        );
      })}</ul>
    </section>
  );
}

/** Every device side by side: average, lowest, highest, uptime and alerts (scope DSH-09). */
function TablePanel({ table, days, setDays }: { table: DeviceComparison | null; days: Days; setDays: (d: Days) => void }) {
  const [page, setPage] = useState(1);
  const rows = table?.devices ?? [];
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const at = Math.min(page, pages);
  const n = (v: number | null, d: number, u: string) => (v === null ? '—' : `${formatNumber(v, d)}${u ? ` ${u}` : ''}`);
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-table">
      <div className="panel-head"><div><h2 id="an-table">{t('anTable')}</h2><p>{t('anTableText', { n: days })}</p></div><DaysSeg value={days} onChange={setDays} label={t('anTable')} /></div>
      {!table ? <Loading /> : rows.length === 0 ? <p className="panel-body muted">{t('analyticsNoData')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{t('anTable')}</caption>
          <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('analyticsCompareReading')}</th><th scope="col" className="n">{t('anAvg')}</th><th scope="col" className="n">{t('anMin')}</th><th scope="col" className="n">{t('anMax')}</th><th scope="col" className="n">{t('anUp')}</th><th scope="col" className="n">{t('anAlerts')}</th></tr></thead>
          <tbody>{rows.slice((at - 1) * 25, at * 25).map((r) => (
            <tr key={r.id}><td className="primary-cell"><Link to={`/devices/${r.id}`}>{r.name}</Link><small style={{ fontFamily: 'inherit' }}><TypeName type={r.typeKey} label={DEVICE_TYPES[r.typeKey]?.label ?? r.typeKey} />, {r.siteName}</small></td>
              <td data-label={t('analyticsCompareReading')}>{r.label}</td>
              <td data-label={t('anAvg')} className="n">{n(r.avg, r.decimals, r.unit)}</td><td data-label={t('anMin')} className="n">{n(r.min, r.decimals, r.unit)}</td><td data-label={t('anMax')} className="n">{n(r.max, r.decimals, r.unit)}</td>
              <td data-label={t('anUp')} className="n">{n(r.uptime, 1, '%')}</td><td data-label={t('anAlerts')} className="n">{r.alerts}</td></tr>
          ))}</tbody>
        </table>
      )}
      {pages > 1 && <div className="pager"><button className="btn" disabled={at <= 1} onClick={() => setPage(at - 1)}>{t('prev')}</button><span className="num">{t('pageOf', { page: at, pages })}</span><button className="btn" disabled={at >= pages} onClick={() => setPage(at + 1)}>{t('next')}</button></div>}
    </section>
  );
}

function EnergyPanel({ sites }: { sites: { id: string; name: string }[] }) {
  const [days, setDays] = useState<Days>(30);
  const [site, setSite] = useState('');
  const q = useLoad<DailySeries>(`/analytics/energy?days=${days}${site ? `&site=${encodeURIComponent(site)}` : ''}`);
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-energy">
      <div className="panel-head">
        <h2 id="an-energy">{t('analyticsEnergy')}</h2>
        <div className="toolbar" style={{ alignItems: 'flex-end' }}>
          {sites.length > 1 && <SiteSelect id="an-site" value={site} sites={sites} onChange={setSite} all />}
          <DaysSeg value={days} onChange={setDays} label={t('analyticsEnergy')} />
        </div>
      </div>
      <div className="panel-body">
        {q.error && !q.data ? <LoadError error={q.error} onRetry={q.reload} /> : !q.data ? <div className="skeleton" style={{ height: 280 }} />
          : q.data.series.length === 0 ? <p className="muted">{t('analyticsEnergyEmpty')}</p>
          : <DailyChart data={q.data} decimals={1} kind="bar" title={t('analyticsEnergy')} theme={theme()} />}
      </div>
    </section>
  );
}

function MixPanel() {
  const { offline } = useOffline();
  const q = useLoad<FleetMix>('/analytics/fleet-mix');
  const bar = (parts: { n: number; cls: string; label: string }[], total: number) => (
    <div className="mix-bar" aria-hidden="true">{parts.map((p) => p.n > 0 && <span key={p.cls} className={p.cls} style={{ flexGrow: p.n }} title={`${p.label}: ${p.n}`} />)}{total === 0 && <span className="mix-empty" />}</div>
  );
  const sum = q.data?.all;
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-mix">
      <div className="panel-head"><h2 id="an-mix">{t('analyticsMix')}</h2></div>
      {q.error && !q.data ? <p className="panel-body" role="alert">{offline ? t('offlineNeedsConnection') : q.error.message}</p> : !q.data || !sum ? <div className="panel-body"><div className="skeleton" /></div> : (
        <div className="panel-body" style={{ display: 'grid', gap: 16 }}>
          <div className="mix-grid">
            <div>
              <h3>{t('analyticsMixState')}</h3>
              {bar([{ n: sum.online, cls: 'mix-online', label: t('stOnline') }, { n: sum.offline, cls: 'mix-offline', label: t('stOffline') }, { n: sum.never, cls: 'mix-never', label: t('stNever') }], sum.total)}
              <ul className="mix-legend">
                <li><StateSymbol tone="online" /> {t('stOnline')} <b className="num">{formatNumber(sum.online)}</b></li>
                <li><StateSymbol tone="offline" /> {t('stOffline')} <b className="num">{formatNumber(sum.offline)}</b></li>
                <li><StateSymbol tone="never" /> {t('stNever')} <b className="num">{formatNumber(sum.never)}</b></li>
              </ul>
            </div>
            <div>
              <h3>{t('analyticsMixNetwork')}</h3>
              {bar([{ n: sum.WiFi, cls: 'mix-wifi', label: 'Wi-Fi' }, { n: sum.LTE, cls: 'mix-lte', label: 'LTE' }], sum.total)}
              <ul className="mix-legend">
                <li><span className="sw mix-wifi" aria-hidden="true" /> Wi-Fi <b className="num">{formatNumber(sum.WiFi)}</b></li>
                <li><span className="sw mix-lte" aria-hidden="true" /> LTE <b className="num">{formatNumber(sum.LTE)}</b></li>
              </ul>
            </div>
          </div>
          {q.data.bySite.length > 1 && (
            <table className="ltable">
              <caption>{t('analyticsMixSite')}</caption>
              <thead><tr><th scope="col">{t('colSite')}</th><th scope="col" className="n">{t('stOnline')}</th><th scope="col" className="n">{t('stOffline')}</th><th scope="col" className="n">{t('stNever')}</th><th scope="col" className="n">Wi-Fi</th><th scope="col" className="n">LTE</th></tr></thead>
              <tbody>{q.data.bySite.map((r) => (
                <tr key={r.siteId}>
                  <td className="primary-cell"><b>{r.siteName}</b></td>
                  <td data-label={t('stOnline')} className="n">{r.online}</td><td data-label={t('stOffline')} className="n">{r.offline}</td><td data-label={t('stNever')} className="n">{r.never}</td>
                  <td data-label="Wi-Fi" className="n">{r.WiFi}</td><td data-label="LTE" className="n">{r.LTE}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

function ComparePanel() {
  const [typeKey, setTypeKey] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [metric, setMetric] = useState('');
  const [days, setDays] = useState<Days>(30);
  const [devices, setDevices] = useState<FleetDevice[]>([]);
  const [all, setAll] = useState<FleetDevice[]>([]);
  useEffect(() => {
    // Every visible device, 200 at a time, to know which types exist.
    let alive = true;
    (async () => {
      const out: FleetDevice[] = [];
      for (let page = 1; page <= 10; page++) {
        const r = await api<FleetResponse>('GET', `/fleet?pageSize=200&page=${page}`);
        out.push(...r.devices);
        if (out.length >= r.total) break;
      }
      if (alive) setAll(out);
    })().catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const typeKeys = useMemo(() => [...new Set(all.map((d) => d.typeKey))].filter((k) => DEVICE_TYPES[k]).sort((a, b) => DEVICE_TYPES[a]!.label.localeCompare(DEVICE_TYPES[b]!.label)), [all]);
  const numeric = typeKey ? DEVICE_TYPES[typeKey]!.metrics.filter((m) => m.kind === 'number') : [];
  useEffect(() => { setDevices(all.filter((d) => d.typeKey === typeKey).sort((a, b) => a.name.localeCompare(b.name))); }, [all, typeKey]);
  const q = useLoad<DailySeries>(chosen.length && metric ? `/analytics/compare?devices=${chosen.map(encodeURIComponent).join(',')}&metric=${encodeURIComponent(metric)}&days=${days}` : null);
  const m = numeric.find((x) => x.key === metric);
  const pickType = (k: string) => {
    setTypeKey(k); setChosen([]);
    const def = DEVICE_TYPES[k];
    const first = def?.metrics.find((x) => x.key === def.primary && x.kind === 'number') ?? def?.metrics.find((x) => x.kind === 'number');
    setMetric(first?.key ?? '');
  };
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="an-cmp">
      <div className="panel-head"><h2 id="an-cmp">{t('analyticsCompare')}</h2><p>{t('analyticsCompareLede')}</p></div>
      <div className="panel-body" style={{ display: 'grid', gap: 14 }}>
        <div className="toolbar" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ minWidth: 220 }}>
            <label htmlFor="cmp-type">{t('analyticsCompareType')}</label>
            <select id="cmp-type" className="select" value={typeKey} onChange={(e) => pickType(e.target.value)}>
              <option value="">—</option>
              {typeKeys.map((k) => <option key={k} value={k}>{DEVICE_TYPES[k]!.label}</option>)}
            </select>
          </div>
          {typeKey && numeric.length > 0 && (
            <div className="field" style={{ minWidth: 200 }}>
              <label htmlFor="cmp-metric">{t('analyticsCompareReading')}</label>
              <select id="cmp-metric" className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
                {numeric.map((x) => <option key={x.key} value={x.key}>{x.label}{x.kind === 'number' && x.unit ? ` (${x.unit})` : ''}</option>)}
              </select>
            </div>
          )}
          <DaysSeg value={days} onChange={setDays} label={t('analyticsCompare')} />
        </div>
        {typeKey && (
          <fieldset className="pick-list">
            <legend>{t('analyticsCompareDevices')}</legend>
            {devices.map((d) => {
              const on = chosen.includes(d.id);
              return (
                <label key={d.id} className="check">
                  <input type="checkbox" checked={on} disabled={!on && chosen.length >= 5} onChange={() => setChosen(on ? chosen.filter((x) => x !== d.id) : [...chosen, d.id])} />
                  {' '}{d.name} <span className="muted">· {d.siteName}</span>
                </label>
              );
            })}
          </fieldset>
        )}
        {!chosen.length || !metric ? <p className="muted" style={{ margin: 0 }}>{t('analyticsCompareEmpty')}</p>
          : q.error && !q.data ? <LoadError error={q.error} onRetry={q.reload} />
          : !q.data ? <Loading />
          : q.data.series.every((s) => s.values.every((v) => v === null)) ? <p className="muted">{t('analyticsNoData')}</p>
          : <DailyChart data={q.data} decimals={m && m.kind === 'number' ? m.decimals : 1} title={`${t('analyticsCompare')}: ${m?.label ?? ''}`} theme={theme()} />}
      </div>
    </section>
  );
}
