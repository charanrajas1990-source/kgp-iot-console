import { Link } from 'react-router';
import { formatAgo, readingPicture } from '@kgp/shared';
import { formatValue, modeWord, type Shown } from '../lib/device.ts';
import { t } from '../lib/strings.ts';
import { Icon } from './Icon.tsx';
import { StateTag } from './StateTag.tsx';
import { RangeScale } from './instruments/RangeScale.tsx';
import { TypePicture } from './Picture.tsx';

/** One device: type icon, name, location, state, main and key readings, network, mode, last seen. */
export function DeviceCard({ s, now }: { s: Shown; now: Date }) {
  const type = s.type;
  const key = s.breach?.metric ?? type?.primary ?? '';
  const main = formatValue(type, key, s.values[key]);
  const mainLabel = type?.metrics.find((m) => m.key === key)?.label ?? '';
  const more = (type?.metrics ?? []).filter((m) => m.key !== key && s.values[m.key] !== undefined).slice(0, 4);
  const flash = s.arrivedAt && Date.now() - s.arrivedAt < 1500;
  return (
    <li className="dcard">
      <div className="dcard-head">
        <TypePicture type={s.device.typeKey} size={54} />
        <div className="dcard-title">
          <Link to={`/devices/${s.device.id}`} className="dcard-name">{s.device.name}</Link>
          <span className="dcard-sub">{s.device.siteName} · {type?.label ?? s.device.typeKey}</span>
        </div>
      </div>
      <div className="dcard-main">
        <div>
          <span className="dcard-label">{mainLabel}</span>
          <span className="dcard-value">
            <b key={`${s.device.id}-${s.arrivedAt ?? 0}`} className={`num${flash ? ' value-flash' : ''}`}>{main.text}</b>
            {main.unit && <span className="unit">{main.unit}</span>}
          </span>
        </div>
        <div className="dcard-state">
          <StateTag s={s} />
          <span className="dcard-seen"><Icon name="clock" size={15} /> {formatAgo(s.lastSeenAt, now)}</span>
        </div>
      </div>
      <RangeScale s={s} metricKey={key} />
      {more.length > 0 && (
        <dl className="dcard-grid">
          {more.map((m) => {
            const v = formatValue(type, m.key, s.values[m.key]);
            return (
              <div key={m.key}>
                <dt><span aria-hidden>{readingPicture(s.device.typeKey, m.key)}</span> {m.label}</dt>
                <dd className="num">{v.text}{v.unit && <span className="unit">{v.unit}</span>}</dd>
              </div>
            );
          })}
        </dl>
      )}
      <div className="dcard-foot">
        <span className="chip"><Icon name={s.device.network === 'WiFi' ? 'wifi' : 'lte'} size={15} /> {s.device.network === 'WiFi' ? t('annWifi') : t('annLte')}</span>
        {s.device.mode && <span className="chip">{modeWord(s.device.mode)}</span>}
        {s.device.mode === 'auto' && s.device.scheduleText && <span className="dcard-times"><Icon name="clock" size={15} /> {s.device.scheduleText}</span>}
        {s.device.simulated && <span className="tag tag-sim">{t('simulated')}</span>}
        <Link to={`/devices/${s.device.id}`} className="dcard-more" aria-label={`${t('cardDetails')}: ${s.device.name}`}>{t('cardDetails')} <Icon name="chevron" size={16} /></Link>
      </div>
    </li>
  );
}
