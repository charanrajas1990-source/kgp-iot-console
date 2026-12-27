import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { formatDateTime } from '@kgp/shared';
import { useLive } from '../lib/live.ts';
import { useNotices } from '../lib/notices.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { Icon } from './Icon.tsx';

/** Bell in the top bar (scope 9.2, 8.2): alerts not dealt with, requests to decide, answers to own requests. */
export function Bell({ on }: { on: boolean }) {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const l = useLive();
  const n = useNotices(on, `${pathname}|${l.alertTick}`);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { setOpen(false); }, [pathname]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!on) return null;
  const count = n?.count ?? 0;
  const label = count ? t('bellCount', { n: count }) : t('bellNone');
  return (
    <div className="bell" ref={box}>
      <button type="button" className="btn btn-quiet icon-btn" aria-expanded={open} aria-controls="bell-panel" aria-label={label} title={label} onClick={() => setOpen(!open)}>
        <Icon name="bell" />{count > 0 && <span className="bell-n" aria-hidden>{count > 99 ? '99+' : count}</span>}
      </button>
      {open && (
        <div className="bell-panel" id="bell-panel" role="region" aria-label={t('bellTitle')}>
          {!n ? <p>{t('loading')}</p> : count === 0 ? <p>{t('bellEmpty')}</p> : (
            <>
              {n.approvals.length > 0 && <><h2>{t('bellApprovals')}</h2><ul>{n.approvals.map((a) => <li key={a.id}><Link to={`/approvals/${a.id}`}><b>{a.title}</b><small>{a.requestedByName}, {formatDateTime(a.at)}</small></Link></li>)}</ul></>}
              {n.results.length > 0 && <><h2>{t('bellResults')}</h2><ul>{n.results.map((a) => <li key={a.id}><Link to={`/approvals/${a.id}`}><b>{a.title}</b><small>{a.outcome === 'failed' ? t('apprFailed') : `${t(`appr_${a.status}` as StringKey)}.`} {formatDateTime(a.at)}</small></Link></li>)}</ul></>}
              {n.alerts.length > 0 && <><h2>{t('bellAlerts', { n: n.alertCount })}</h2><ul>{n.alerts.map((a) => <li key={a.id}><Link to={`/devices/${a.deviceId}`}><b>{a.deviceName}</b><small>{a.text}, {formatDateTime(a.at)}</small></Link></li>)}</ul>
                <Link className="bell-all" to="/alerts">{t('bellAll')}</Link></>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
