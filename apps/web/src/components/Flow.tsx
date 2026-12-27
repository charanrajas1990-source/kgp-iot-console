import type { FleetDevice } from '@kgp/shared';
import { secondsText } from '@kgp/shared';
import type { Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { Picture } from './Picture.tsx';

interface Node { picture: string; label: string; sub: string }

/** How messages travel, left to right. The dots move only while messages really arrive. */
function Flow({ nodes, moving }: { nodes: Node[]; moving: boolean }) {
  return (
    <ol className={`flow${moving ? ' is-moving' : ''}`}>
      {nodes.map((n) => (
        <li key={n.label}><Picture of={n.picture} size={52} /><b>{n.label}</b><span className="num">{n.sub}</span></li>
      ))}
    </ol>
  );
}

/** The client's prototype, "How your fleet connects", with real counts. */
export function FleetFlow({ all }: { all: Shown[] }) {
  const online = all.filter((s) => s.conn === 'online').length;
  const net = (n: string) => t('flowDevices', { n: all.filter((s) => s.device.network === n).length });
  return (
    <section className="panel flow-panel" aria-labelledby="flow-t">
      <div className="panel-head"><h2 id="flow-t">{t('flowTitle')}</h2><p>{t('flowText')}</p></div>
      <Flow moving={online > 0} nodes={[
        { picture: '📟', label: t('flowSensors'), sub: t('flowDevices', { n: all.length }) },
        { picture: '📶', label: t('annWifi'), sub: net('WiFi') },
        { picture: '📡', label: t('annLte'), sub: net('LTE') },
        { picture: '☁️', label: t('flowBroker'), sub: online ? t('flowReceiving', { n: online }) : t('flowWaiting') },
        { picture: '🧮', label: t('flowConsole'), sub: t('flowConsoleSub') },
      ]} />
    </section>
  );
}

/** The same for one device. */
export function DeviceFlow({ d, s }: { d: FleetDevice; s: Shown }) {
  const on = s.conn === 'online';
  const net = d.network === 'WiFi' ? t('annWifi') : t('annLte');
  return (
    <section className="panel flow-panel" style={{ marginBottom: 16 }} aria-labelledby="dflow-t">
      <div className="panel-head"><h2 id="dflow-t">{t('flowDeviceTitle')}</h2><p>{on ? t('flowEvery', { every: secondsText(d.expectedIntervalSec) }) : t(s.conn === 'never' ? 'flowNever' : 'flowStopped')}</p></div>
      <Flow moving={on} nodes={[
        { picture: '📟', label: t('flowSensor'), sub: t('flowReadings', { n: s.type?.metrics.length ?? 0 }) },
        { picture: '🧠', label: t('flowBoard'), sub: d.network === 'LTE' ? t('flowBoardLte') : t('flowBoardWifi') },
        { picture: d.network === 'LTE' ? '📡' : '📶', label: net, sub: on ? t('flowConnected') : t('stOffline') },
        { picture: '☁️', label: t('flowBroker'), sub: t('flowTopic') },
        { picture: '🖥️', label: t('flowConsole'), sub: t('flowLive') },
      ]} />
    </section>
  );
}
