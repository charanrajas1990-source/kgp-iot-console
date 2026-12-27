import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { isInstalled, isIos } from '../lib/install.ts';
import { pushState, turnPushOff, turnPushOn } from '../lib/push.ts';
import { t } from '../lib/strings.ts';

/** Notifications on this phone or computer (scope ALT-06, APR-03). */
export function PushPanel() {
  const me = useMe();
  const [state, setState] = useState<'unsupported' | 'blocked' | 'on' | 'off' | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { pushState().then(setState).catch(() => setState('unsupported')); }, []);
  if (!me.pushKey || state === null) return null;
  const run = (fn: () => Promise<string>) => async () => {
    setBusy(true); setNote('');
    try { setNote(await fn()); setState(await pushState()); } catch (e) { setNote(e instanceof ApiError ? e.message : t('pushFailed')); } finally { setBusy(false); }
  };
  return (
    <section className="panel panel-body" style={{ marginTop: 16 }} aria-labelledby="push-title">
      <h2 id="push-title">{t('pushTitle')}</h2>
      <p>{state === 'on' ? t('pushOn') : state === 'blocked' ? t('pushBlocked') : state === 'unsupported' ? t(isIos() && !isInstalled() ? 'pushIos' : 'pushUnsupported') : t('pushOff')}</p>
      <div className="toolbar">
        {state === 'off' && <button className="btn btn-primary" disabled={busy} onClick={() => void run(async () => ((await turnPushOn(me.pushKey!)) === 'on' ? t('pushNowOn') : t('pushBlocked')))()}>{t('pushTurnOn')}</button>}
        {state === 'on' && <>
          <button className="btn" disabled={busy} onClick={() => void run(async () => ((await api<{ sent: number }>('POST', '/auth/push/test')).sent ? t('pushTestSent') : t('pushTestNone')))()}>{t('pushTest')}</button>
          <button className="btn" disabled={busy} onClick={() => void run(async () => { await turnPushOff(); return t('pushNowOff'); })()}>{t('pushTurnOff')}</button>
        </>}
      </div>
      <p role="status" aria-live="polite" className="hint">{note}</p>
    </section>
  );
}
