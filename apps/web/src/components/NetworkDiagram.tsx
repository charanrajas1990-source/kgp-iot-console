import { useState } from 'react';
import { Link } from 'react-router';
import type { FleetDevice, SiteDto } from '@kgp/shared';
import { rank, shown, stateWord, type Shown } from '../lib/device.ts';
import type { LiveEntry } from '../lib/live.ts';
import { t } from '../lib/strings.ts';
import { Icon, StateSymbol } from './Icon.tsx';

export interface NetworkSite extends SiteDto {
  stops: FleetDevice[];
}

const MAX_STOPS_PER_LANE = 60;
const PULSE_MS = 1200;

function Stop({ s, nowMs }: { s: Shown; nowMs: number }) {
  const [tip, setTip] = useState(false);
  const pulsing = s.arrivedAt !== undefined && nowMs - s.arrivedAt < PULSE_MS;
  const label = `${s.device.name}, ${stateWord(s)}`;
  return (
    <Link
      to={`/devices/${s.device.id}`}
      className={`stop state-${s.tone}${pulsing ? ' pulsing' : ''}`}
      aria-label={label}
      onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)} onFocus={() => setTip(true)} onBlur={() => setTip(false)}
    >
      <StateSymbol tone={s.tone} size={s.tone === 'online' ? 12 : 15} />
      {pulsing && <span key={s.arrivedAt} className="pulse" aria-hidden />}
      {tip && <span className="stop-tip" aria-hidden>{label}</span>}
    </Link>
  );
}

function Lane({ kind, items, nowMs, onMore }: { kind: 'WiFi' | 'LTE'; items: Shown[]; nowMs: number; onMore: () => void }) {
  const visible = items.slice(0, MAX_STOPS_PER_LANE);
  return (
    <div className={`lane ${kind === 'LTE' ? 'lane-lte' : 'lane-wifi'}`}>
      <span className="lane-label">{kind === 'LTE' ? t('legendLte') : t('legendWifi')}</span>
      <div className="lane-track">
        {items.length === 0 && <span className="lane-empty">{t('noLaneDevices')}</span>}
        {visible.map((s) => <Stop key={s.device.id} s={s} nowMs={nowMs} />)}
        {items.length > visible.length && (
          <button type="button" className="more-stops" onClick={onMore}>+{items.length - visible.length}</button>
        )}
      </div>
    </div>
  );
}

export function NetworkDiagram(props: {
  sites: NetworkSite[];
  entries: Map<string, LiveEntry>;
  now: Date;
  selectedSite: string;
  onSelectSite: (id: string) => void;
}) {
  const [asList, setAsList] = useState(false);
  const nowMs = Date.now();
  const rows = props.sites.map((site) => {
    const items = site.stops.map((d) => shown(d, props.entries.get(d.id), props.now));
    // Problems first along each line, so faults are seen immediately.
    items.sort((a, b) => rank(a) - rank(b) || a.device.name.localeCompare(b.device.name));
    return {
      site, items,
      problems: items.filter((s) => rank(s) < 3).length,
      online: items.filter((s) => s.conn === 'online').length,
      offline: items.filter((s) => s.conn === 'offline').length,
      breach: items.filter((s) => s.breach).length,
    };
  });

  return (
    <section className="panel diagram" aria-labelledby="net-title">
      <div className="panel-head">
        <div>
          <h2 id="net-title">{t('diagramTitle')}</h2>
          <p>{t('diagramHelp')}</p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {props.selectedSite && <button className="btn" onClick={() => props.onSelectSite('')}>{t('diagramShowAll')}</button>}
          <button className="btn btn-quiet" onClick={() => setAsList(!asList)} aria-pressed={asList}>
            <Icon name={asList ? 'diagram' : 'list'} /> {asList ? t('diagramDiagramToggle') : t('diagramListToggle')}
          </button>
        </div>
      </div>

      {asList ? (
        <table className="site-list">
          <caption className="sr-only">{t('diagramTitle')}</caption>
          <thead><tr><th scope="col">{t('colSite')}</th><th scope="col" className="n">{t('colDevice')}</th><th scope="col" className="n">{t('annOnline')}</th><th scope="col" className="n">{t('annOffline')}</th><th scope="col" className="n">{t('annAttention')}</th><th scope="col"><span className="sr-only">Filter</span></th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.site.id}>
                <th scope="row">{r.site.name}</th>
                <td className="n">{r.items.length}</td><td className="n">{r.online}</td><td className="n">{r.offline}</td><td className="n">{r.breach}</td>
                <td><button className="btn btn-quiet" aria-pressed={props.selectedSite === r.site.id} onClick={() => props.onSelectSite(props.selectedSite === r.site.id ? '' : r.site.id)}>{t('filterSite')}: {r.site.name}</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <>
          <div className="diagram-rows">
            {rows.map((r) => (
              <div className="station" key={r.site.id}>
                <span className="trunk" aria-hidden />
                <button
                  type="button" className="station-btn" aria-pressed={props.selectedSite === r.site.id}
                  onClick={() => props.onSelectSite(props.selectedSite === r.site.id ? '' : r.site.id)}
                  aria-label={`${r.site.name}: ${t('stationSummary', { n: r.items.length })}${r.problems ? `, ${t('stationProblems', { n: r.problems })}` : ''}. ${t('filterSite')}`}
                >
                  <span className="station-node" aria-hidden />
                  <span className="station-name">{r.site.name}</span>
                  <span className="station-meta">
                    <span>{t('stationSummary', { n: r.items.length })}</span>
                    {r.problems > 0 && <span className="state state-attention"><StateSymbol tone="attention" size={12} />{t('stationProblems', { n: r.problems })}</span>}
                  </span>
                </button>
                <div className="lanes">
                  <Lane kind="WiFi" items={r.items.filter((s) => s.device.network === 'WiFi')} nowMs={nowMs} onMore={() => props.onSelectSite(r.site.id)} />
                  <Lane kind="LTE" items={r.items.filter((s) => s.device.network === 'LTE')} nowMs={nowMs} onMore={() => props.onSelectSite(r.site.id)} />
                </div>
              </div>
            ))}
          </div>
          <div className="panel-body diagram-legend" style={{ borderTop: '1px solid var(--line)', paddingTop: 10, paddingBottom: 10 }} aria-hidden>
            <span><svg width="28" height="6"><line x1="0" y1="3" x2="28" y2="3" stroke="var(--line-strong)" strokeWidth="2" /></svg> {t('legendWifi')}</span>
            <span><svg width="28" height="6"><line x1="0" y1="3" x2="28" y2="3" stroke="var(--line-strong)" strokeWidth="2" strokeDasharray="4 3" /></svg> {t('legendLte')}</span>
            <span className="state state-online"><StateSymbol tone="online" size={12} /> {t('legendOnline')}</span>
            <span className="state state-attention"><StateSymbol tone="attention" /> {t('legendAttention')}</span>
            <span className="state state-fault"><StateSymbol tone="fault" /> {t('legendOffline')}</span>
            <span className="state state-never"><StateSymbol tone="never" /> {t('legendNever')}</span>
            <span>{t('legendPulse')}</span>
          </div>
        </>
      )}
    </section>
  );
}
