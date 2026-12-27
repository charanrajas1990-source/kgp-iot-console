import { useState } from 'react';
import { Link } from 'react-router';
import { DEVICE_TYPES, readingPicture, secondsText, type TypeIntervalDto, type TypeRuleDto } from '@kgp/shared';
import { TypePicture } from '../components/Picture.tsx';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { windowText } from './Intervals.tsx';
import { LoadError, Loading, PageHead } from './manage/common.tsx';

/** Every device type's profile: parameters, controls, alert limits and default intervals (scope SET-03). */
export function DeviceTypes() {
  const rules = useLoad<{ types: TypeRuleDto[] }>('/alert-rules');
  const speeds = useLoad<{ types: TypeIntervalDto[] }>('/intervals');
  const [q, setQ] = useState('');
  const error = rules.error ?? speeds.error;
  if (error) return <LoadError error={error} onRetry={() => { rules.reload(); speeds.reload(); }} />;
  if (!rules.data || !speeds.data) return <Loading />;
  const types = Object.values(DEVICE_TYPES).sort((a, b) => a.label.localeCompare(b.label)).filter((x) => x.label.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <>
      <PageHead title={t('dtTitle')} lede={t('dtLede', { n: Object.keys(DEVICE_TYPES).length })} />
      <div className="field" style={{ maxWidth: 360, marginBottom: 16 }}>
        <label htmlFor="dt-q">{t('dtFind')}</label>
        <input id="dt-q" className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {types.length === 0 && <p>{t('dtNone')}</p>}
      <ul className="type-list">
        {types.map((x) => {
          const rule = rules.data!.types.find((r) => r.typeKey === x.key);
          const iv = speeds.data!.types.find((r) => r.typeKey === x.key);
          const m = rule?.limit && x.metrics.find((y) => y.key === rule.limit!.metric);
          const unit = m?.unit ? ` ${m.unit}` : '';
          return (
            <li key={x.key} className="panel">
              <div className="panel-head"><h2><TypePicture type={x.key} /> {x.label}</h2></div>
              <dl className="facts panel-body">
                <dt>{t('dtParams')}</dt><dd>{x.metrics.map((y) => `${readingPicture(x.key, y.key)} ${y.label}${y.unit ? ` (${y.unit})` : ''}`).join(', ')}</dd>
                <dt>{t('dtControls')}</dt><dd>{x.controllable ? [x.controlLabels?.on ?? t('dtOn'), x.controlLabels?.off ?? t('dtOff'), x.controlLabels?.auto ?? t('dtAuto')].join(', ') : t('dtReadOnly')}</dd>
                <dt>{t('dtLimit')}</dt><dd>{rule?.enabled && rule.limit ? `${m?.label ?? rule.limit.metric}: ${[rule.limit.low !== undefined ? t('dtBelow', { v: `${rule.limit.low}${unit}` }) : '', rule.limit.high !== undefined ? t('dtAbove', { v: `${rule.limit.high}${unit}` }) : ''].filter(Boolean).join(', ')}` : t('dtNoLimit')} <Link to="/alerts/rules">{t('dtChange')}</Link></dd>
                <dt>{t('dtInterval')}</dt><dd>{iv ? `${t('ivLive')}: ${secondsText(iv.plan.liveSec)}, ${t('ivIdle')}: ${secondsText(iv.plan.idleSec)}, ${windowText(iv.plan)}` : '—'} <Link to="/settings/intervals">{t('dtChange')}</Link></dd>
              </dl>
            </li>
          );
        })}
      </ul>
    </>
  );
}
