import { Link } from 'react-router';
import { formatNumber, getType } from '@kgp/shared';
import type { Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { TypePicture } from './Picture.tsx';

const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/** Devices that measure an electric current, live. The more current, the longer the bar and the quicker its dot. */
export function PowerFlow({ all }: { all: Shown[] }) {
  const rows = all.filter((s) => s.type?.metrics.some((m) => m.key === 'current' || m.key === 'panelCurrent')).map((s) => ({
    s, amps: num(s.values.current ?? s.values.panelCurrent), volts: num(s.values.voltage ?? s.values.panelVoltage),
    // The device's own power reading. Volts times amps would ignore the power factor.
    power: s.type!.metrics.find((m) => (m.key === 'load' || m.key === 'power') && (m.unit === 'W' || m.unit === 'kW')),
  })).sort((a, b) => (b.s.conn === 'online' ? b.amps ?? 0 : -1) - (a.s.conn === 'online' ? a.amps ?? 0 : -1) || a.s.device.name.localeCompare(b.s.device.name));
  const max = Math.max(1, ...rows.filter((r) => r.s.conn === 'online').map((r) => r.amps ?? 0));
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="pf-t">
      <div className="panel-head"><h2 id="pf-t">{t('pfTitle')}</h2><p>{t('pfText')}</p></div>
      {rows.length === 0 ? <p className="panel-body muted">{t('pfNone')}</p> : (
        <ul className="pflow">{rows.map(({ s, amps, volts, power }) => {
          const on = s.conn === 'online' && amps !== undefined;
          const w = power ? num(s.values[power.key]) : undefined;
          return (
            <li key={s.device.id} className={on ? '' : 'is-off'}>
              <TypePicture type={s.device.typeKey} />
              <span className="pflow-name"><Link to={`/devices/${s.device.id}`}>{s.device.name}</Link><small>{getType(s.device.typeKey)?.label}, {s.device.siteName}</small></span>
              <span className="pflow-bar" aria-hidden><i style={{ width: `${on ? (amps / max) * 100 : 0}%` }}>{on && amps > 0 && <u style={{ animationDuration: `${Math.max(0.8, 3 - Math.min(amps, 25) * 0.09).toFixed(2)}s` }} />}</i></span>
              <span className="pflow-val num">{on ? <><b>{formatNumber(amps, 1)} A</b><small>{[volts !== undefined ? `${formatNumber(volts, 0)} V` : '', w !== undefined ? `${formatNumber(w, power!.decimals)} ${power!.unit}` : ''].filter(Boolean).join(', ')}</small></> : <small>{t(s.conn === 'never' ? 'stNever' : 'stOffline')}</small>}</span>
            </li>
          );
        })}</ul>
      )}
    </section>
  );
}
