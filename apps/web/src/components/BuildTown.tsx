import { Link } from 'react-router';
import { can, DEVICE_TYPES, FAMILY_LABELS, TYPE_FAMILY, type Family } from '@kgp/shared';
import { useMe } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';
import { Icon } from './Icon.tsx';
import { Landmark } from './Landmarks.tsx';

const FAMILIES = (Object.keys(FAMILY_LABELS) as Family[]).map((f) => ({ label: FAMILY_LABELS[f], types: Object.values(DEVICE_TYPES).filter((d) => TYPE_FAMILY[d.key] === f) }));

/** The overview before the first device: what to do first, then every kind of device to start from. */
export function BuildTown({ sites }: { sites: number }) {
  const me = useMe();
  const adds = me.features.deviceManagement && can(me, 'manageDevices');
  const addsSites = me.features.sites && can(me, 'manageSettings') && me.siteIds === '*';
  if (!adds) return <div className="panel empty" style={{ marginTop: 26 }}><h3>{t('noDevices')}</h3><p>{t('noDevicesHint')}</p></div>;
  const steps = [
    { done: sites > 0, title: t('buildSite'), text: sites > 0 ? t('buildSiteDone', { n: sites }) : t('buildSiteText'), to: addsSites && !sites ? '/manage/sites' : '', action: t('addSite') },
    { done: false, title: t('buildDevice'), text: t('buildDeviceText'), to: sites > 0 ? '/manage/devices/new' : '', action: t('addDevice') },
    { done: false, title: t('buildCode'), text: t('buildCodeText'), to: '', action: '' },
  ];
  const current = steps.findIndex((s) => !s.done);
  return (
    <>
      <ol className="build-steps" aria-label={t('buildTitle')}>
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? 'is-done' : i === current ? 'is-now' : ''}>
            <span className="build-n" aria-hidden>{s.done ? <Icon name="tick" size={26} /> : i + 1}</span>
            <div>
              <h2>{s.title}{s.done && <span className="sr-only">, {t('buildDone')}</span>}</h2>
              <p>{s.text}</p>
              {s.to && <Link className="btn btn-primary" to={s.to}><Icon name="plus" /> {s.action}</Link>}
            </div>
          </li>
        ))}
      </ol>
      <section className="build-kinds" aria-labelledby="kinds-t">
        <h2 id="kinds-t">{t('buildKinds')}</h2>
        <p className="muted">{t(sites > 0 ? 'buildKindsText' : 'buildKindsWait')}</p>
        <div className="build-families">{FAMILIES.map(({ label, types }) => (
          <div key={label}>
            <h3>{label}</h3>
            <ul>
              {types.map((d) => <li key={d.key}><Link to={`/manage/devices/new?type=${d.key}`}><Landmark kind={d.key} scale={0.8} /><span>{d.label}</span></Link></li>)}
            </ul>
          </div>
        ))}</div>
      </section>
    </>
  );
}
