import { useState } from 'react';
import { Link } from 'react-router';
import { formatDateTime, type SettingsDto } from '@kgp/shared';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';
import { FormErrors } from '../components/Dialog.tsx';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

export function Settings() {
  const me = useMe();
  const q = useLoad<SettingsDto>('/settings');
  const [flash, setFlash] = useState('');
  const [error, setError] = useState('');
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [busy, setBusy] = useState(false);

  if (q.error) return <LoadError error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Loading />;
  const s = q.data;

  const toggle = async (alertEmails: boolean) => {
    setBusy(true); setError('');
    try { q.setData(await api<SettingsDto>('PUT', '/settings', { alertEmails })); setFlash(t('settingsSaved')); } catch (e) { setError(e instanceof ApiError ? e.message : t('loadFailed')); } finally { setBusy(false); }
  };
  const toggleTwoStep = async (requireTwoStep: boolean) => {
    setBusy(true); setError('');
    try { q.setData(await api<SettingsDto>('PUT', '/settings', { alertEmails: s.alertEmails, requireTwoStep })); setFlash(t('settingsSaved')); } catch (e) { setError(e instanceof ApiError ? e.all.join(' ') || e.message : t('loadFailed')); } finally { setBusy(false); }
  };
  const sendTest = async () => {
    setBusy(true); setTest(null);
    try { setTest(await api<{ ok: boolean; message: string }>('POST', '/settings/test-email')); } catch (e) { setTest({ ok: false, message: e instanceof ApiError ? e.message : t('loadFailed') }); } finally { setBusy(false); }
  };
  const way = s.email.transport === 'outbox' ? t('settingsEmailOutbox') : s.email.transport === 'ses' ? t('settingsEmailSes') : t('settingsEmailOff');

  return (
    <>
      <PageHead title={t('settingsTitle')} lede={t('settingsLede')} />
      <Flash text={flash} />
      {error && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      <section className="panel" aria-labelledby="st-email">
        <div className="panel-head"><h2 id="st-email">{t('settingsEmailTitle')}</h2></div>
        <div className="panel-body" style={{ display: 'grid', gap: 14 }}>
          <dl className="facts">
            <dt>{t('settingsEmailWay')}</dt><dd>{way}</dd>
            <dt>{t('settingsSender')}</dt><dd className="mono">{s.email.from}</dd>
          </dl>
          {s.email.problem && <div className={s.email.transport === 'outbox' ? 'info-box' : 'warn-box'}>{s.email.problem}</div>}
          <label className="check">
            <input type="checkbox" checked={s.alertEmails} disabled={busy} onChange={(e) => void toggle(e.target.checked)} aria-describedby="st-ae-h" /> {t('settingsAlertEmails')}
          </label>
          <span className="hint" id="st-ae-h" style={{ marginTop: -8 }}>{t('settingsAlertEmailsHint')}</span>
          {s.updatedAt && <p className="hint muted" style={{ margin: 0 }}>{s.updatedByName}, {formatDateTime(s.updatedAt)}</p>}
          <div className="toolbar">
            {s.email.configured && <button className="btn" onClick={() => void sendTest()} disabled={busy}>{t('settingsTestEmail')}</button>}
            {me.features.devOutbox && <Link className="btn btn-quiet" to="/dev/outbox">{t('settingsOutboxLink')}</Link>}
          </div>
          <div role="status" aria-live="polite">{test && <div className={test.ok ? 'ok-box' : 'error-box'}>{test.message}</div>}</div>
        </div>
      </section>
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-sec">
        <div className="panel-head"><h2 id="st-sec">{t('twoStepTitle')}</h2></div>
        <div className="panel-body" style={{ display: 'grid', gap: 8 }}>
          <label className="check" style={{ whiteSpace: 'normal' }}>
            <input type="checkbox" checked={s.requireTwoStep} disabled={busy} onChange={(e) => void toggleTwoStep(e.target.checked)} aria-describedby="st-2s-h" /> {t('setRequireTwoStep')}
          </label>
          <span className="hint" id="st-2s-h">{t('setRequireTwoStepHint')} <Link to="/profile">{t('navProfile')}</Link></span>
        </div>
      </section>
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-ctl">
        <div className="panel-head"><h2 id="st-ctl">{t('settingsControlTitle')}</h2></div>
        <div className="panel-body">
          <dl className="facts">
            <dt>{t('settingsTimeout')}</dt><dd>{t('seconds', { n: s.commandTimeoutSec })} <span className="hint muted">· {t('settingsFixedHint')}</span></dd>
            <dt>{t('settingsOffline')}</dt><dd>{s.offlineAfter}</dd>
          </dl>
        </div>
      </section>
      {me.features.billing && <SellerForm s={s} onSaved={(n) => { q.setData(n); setFlash(t('settingsSaved')); }} />}
    </>
  );
}

function SellerForm({ s, onSaved }: { s: SettingsDto; onSaved: (n: SettingsDto) => void }) {
  const [v, setV] = useState(s.seller);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const field = (k: keyof SettingsDto['seller'], label: string, multi = false) => (
    <div className="field">
      <label htmlFor={`sl-${k}`}>{label}</label>
      {multi
        ? <textarea id={`sl-${k}`} className="input" rows={3} maxLength={400} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} />
        : <input id={`sl-${k}`} className="input" maxLength={k === 'phone' ? 40 : 120} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} {...(k === 'email' ? { type: 'email', autoComplete: 'off' } : {})} />}
    </div>
  );
  const save = async () => {
    setBusy(true); setErrors([]);
    try { onSaved(await api<SettingsDto>('PUT', '/settings', { alertEmails: s.alertEmails, seller: v })); } catch (e) { setErrors(e instanceof ApiError ? e.all : [t('loadFailed')]); } finally { setBusy(false); }
  };
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-seller">
      <div className="panel-head"><h2 id="st-seller">{t('settingsSellerTitle')}</h2><p>{t('settingsSellerLede')}</p></div>
      <div className="panel-body" style={{ display: 'grid', gap: 12, maxWidth: 560 }}>
        <FormErrors errors={errors} />
        {field('name', t('sellerName'))}
        {field('address', t('sellerAddress'), true)}
        {field('phone', t('sellerPhone'))}
        {field('email', t('sellerEmail'))}
        <div><button className="btn btn-primary" onClick={() => void save()} disabled={busy || !v.name.trim()}>{t('sellerSave')}</button></div>
      </div>
    </section>
  );
}
