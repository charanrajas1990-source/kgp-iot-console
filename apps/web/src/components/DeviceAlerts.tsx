import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { can, formatDateTime, type AlertDto, type AlertsPage } from '@kgp/shared';
import { api } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useLive } from '../lib/live.ts';
import { useOffline } from '../lib/offline.ts';
import { t } from '../lib/strings.ts';
import { AckDialog, AlertStateTag, latestText, problemText } from './AlertParts.tsx';

/** The last 30 days of alerts for one device, with acknowledge. */
export function DeviceAlerts({ deviceId, siteId }: { deviceId: string; siteId: string }) {
  const me = useMe();
  const live = useLive();
  const { offline } = useOffline();
  const [page, setPage] = useState<AlertsPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [acking, setAcking] = useState<AlertDto | null>(null);
  const tick = live.lastAlert?.deviceId === deviceId ? live.alertTick : 0;
  const load = () => api<AlertsPage>('GET', `/alerts?status=all&device=${encodeURIComponent(deviceId)}&pageSize=10`)
    .then((r) => { setPage(r); setFailed(false); }).catch(() => setFailed(true));
  useEffect(() => { void load(); }, [deviceId, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const mayAck = can(me, 'acknowledgeAlerts', siteId);

  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="dev-alerts-title">
      <div className="panel-head">
        <h2 id="dev-alerts-title">{t('deviceAlertsTitle')}</h2>
        <p><Link to="/alerts">{t('alertsSeeAll')}</Link></p>
      </div>
      {failed && !page ? <p className="panel-body muted" role="status">{offline ? t('offlineNeedsConnection') : t('alertsLoadFailed')}</p> : !page ? null : page.alerts.length === 0 ? (
        <p className="panel-body muted">{t('deviceAlertsEmpty')}</p>
      ) : (
        <table className="ltable">
          <caption className="sr-only">{t('deviceAlertsTitle')}</caption>
          <thead><tr><th scope="col">{t('colProblem')}</th><th scope="col">{t('colOpened')}</th><th scope="col">{t('colStatus')}</th><th scope="col">{t('colAck')}</th><th scope="col"><span className="sr-only">{t('alertAck')}</span></th></tr></thead>
          <tbody>
            {page.alerts.map((a) => (
              <tr key={a.id}>
                <td className="primary-cell"><Link to={`/alerts/${a.id}`}>{problemText(a)}</Link>{latestText(a) && <small>{latestText(a)}</small>}</td>
                <td data-label={t('colOpened')} className="num" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(a.openedAt)}</td>
                <td data-label={t('colStatus')}><AlertStateTag a={a} /></td>
                <td data-label={t('colAck')}>{a.ackAt ? <>{t('alertAcked', { name: a.ackByName ?? '', time: formatDateTime(a.ackAt) })}<small style={{ fontFamily: 'inherit', whiteSpace: 'normal' }}>{a.ackNote}</small></> : <span className="muted">{t('alertNotAcked')}</span>}</td>
                <td className="actions">{!a.ackAt && mayAck && <button className="btn" onClick={() => setAcking(a)}>{t('alertAck')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {acking && <AckDialog alert={acking} onClose={() => setAcking(null)} onDone={() => { setAcking(null); void load(); }} />}
    </section>
  );
}
