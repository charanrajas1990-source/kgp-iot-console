import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { can, formatDateTime, getMetric, getType, secondsText, type AlertDetailDto, type AlertDto, type ReadingsResponse } from '@kgp/shared';
import { AckDialog, AlertStateTag, emailWord, latestText, problemText } from '../components/AlertParts.tsx';
import { HistoryChart } from '../components/HistoryChart.tsx';
import { Icon } from '../components/Icon.tsx';
import { api } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useLive, useNow } from '../lib/live.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

const HOUR = 3600_000;

/** The watched reading from an hour before the alert until it ended (or now), at most a week. */
function AlertChart({ a }: { a: AlertDto }) {
  const [data, setData] = useState<ReadingsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const type = getType(a.typeKey);
  const m = type && a.metric ? getMetric(type, a.metric) : undefined;
  useEffect(() => {
    if (!a.metric) return;
    let alive = true;
    const from = Date.parse(a.openedAt) - HOUR;
    const to = Math.min(a.resolvedAt ? Date.parse(a.resolvedAt) + HOUR : Date.now(), from + 7 * 24 * HOUR);
    api<ReadingsResponse>('GET', `/devices/${a.deviceId}/readings?metric=${a.metric}&from=${new Date(from).toISOString()}&to=${new Date(to).toISOString()}`)
      .then((r) => { if (alive) setData(r); }).catch(() => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, [a.id, a.metric, a.deviceId, a.openedAt, a.resolvedAt]);
  if (!m) return null;
  const limit = a.limit === undefined ? undefined : a.direction === 'low' ? { metric: a.metric!, low: a.limit } : { metric: a.metric!, high: a.limit };
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="ad-chart">
      <div className="panel-head"><h2 id="ad-chart">{t('adChart', { metric: m.label })}</h2><p>{t('adChartSub')}</p></div>
      <div className="panel-body">
        {failed ? <p className="muted" style={{ margin: 0 }}>{t('loadFailed')}</p> : !data ? <Loading /> : data.points.length === 0 ? <p className="muted" style={{ margin: 0 }}>{t('historyEmpty')}</p>
          : <div className="chart-box"><HistoryChart points={data.points} from={data.from} to={data.to} unit={m.unit ?? ''} decimals={m.decimals ?? 1} {...(limit ? { limit } : {})} label={m.label} theme={document.documentElement.dataset.theme ?? 'light'} /></div>}
      </div>
    </section>
  );
}

/** One alert: what happened, on which device, who acknowledged it, and what came before (Appendix A). */
export function AlertDetail() {
  const { id = '' } = useParams();
  const me = useMe();
  const live = useLive();
  const now = useNow(30_000);
  const { data, error, reload } = useLoad<AlertDetailDto>(`/alerts/${encodeURIComponent(id)}`);
  const [acking, setAcking] = useState(false);
  const [flash, setFlash] = useState('');
  useEffect(() => { if (live.lastAlert?.id === id) reload(); }, [live.alertTick]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const a = data.alert;
  const lasted = Math.max(0, Math.round(((a.resolvedAt ? Date.parse(a.resolvedAt) : now.getTime()) - Date.parse(a.openedAt)) / 1000));
  return (
    <>
      <Link to="/alerts" className="back"><Icon name="back" /> {t('alertsTitle')}</Link>
      <PageHead title={problemText(a)} lede={`${a.deviceName}, ${a.siteName}`}
        actions={<><Link className="btn" to={`/devices/${a.deviceId}`}>{t('adOpenDevice')}</Link>{!a.ackAt && can(me, 'acknowledgeAlerts', a.siteId) && <button className="btn btn-primary" onClick={() => setAcking(true)}>{t('alertAck')}</button>}</>} />
      <Flash text={flash} />
      {a.lifeSafety && <div className="notice-safety" style={{ marginBottom: 16 }}>{t('lifeSafety')}</div>}
      <section className="panel" aria-labelledby="ad-facts">
        <div className="panel-head"><h2 id="ad-facts">{t('adFacts')}</h2></div>
        <div className="panel-body"><dl className="facts">
          <dt>{t('colStatus')}</dt><dd><AlertStateTag a={a} /></dd>
          {latestText(a) && <><dt>{t('adNow')}</dt><dd>{latestText(a)}</dd></>}
          <dt>{t('colOpened')}</dt><dd className="num">{formatDateTime(a.openedAt)}</dd>
          <dt>{t(a.resolvedAt ? 'adLasted' : 'adLastsFor')}</dt><dd className="num">{secondsText(lasted)}</dd>
          <dt>{t('colAck')}</dt><dd>{a.ackAt ? <>{t('alertAcked', { name: a.ackByName ?? '', time: formatDateTime(a.ackAt) })}: {a.ackNote}</> : t('alertNotAcked')}</dd>
          <dt>{t('colEmail')}</dt><dd>{emailWord(a.email)}</dd>
        </dl></div>
      </section>
      {a.kind === 'limit' && <AlertChart a={a} />}
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="ad-earlier">
        <div className="panel-head"><h2 id="ad-earlier">{t('adEarlier')}</h2><p>{t('adEarlierSub')}</p></div>
        {data.earlier.length === 0 ? <p className="panel-body muted">{t('adEarlierNone')}</p> : (
          <table className="ltable">
            <caption className="sr-only">{t('adEarlier')}</caption>
            <thead><tr><th scope="col">{t('colProblem')}</th><th scope="col">{t('colOpened')}</th><th scope="col">{t('colStatus')}</th></tr></thead>
            <tbody>{data.earlier.map((x) => (
              <tr key={x.id}><td className="primary-cell"><Link to={`/alerts/${x.id}`}>{problemText(x)}</Link></td><td data-label={t('colOpened')} className="num">{formatDateTime(x.openedAt)}</td><td data-label={t('colStatus')}><AlertStateTag a={x} /></td></tr>
            ))}</tbody>
          </table>
        )}
      </section>
      {acking && <AckDialog alert={a} onClose={() => setAcking(false)} onDone={() => { setAcking(false); setFlash(t('alertAckedOk')); reload(); }} />}
    </>
  );
}
