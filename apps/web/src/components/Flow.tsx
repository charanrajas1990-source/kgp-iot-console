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

/** The way of one device's readings, on its page. */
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
