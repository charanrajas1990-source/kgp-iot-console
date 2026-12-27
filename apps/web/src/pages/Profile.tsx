import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import QRCode from 'qrcode';
import { formatDateTime, type Me, type SessionDto } from '@kgp/shared';
import { FormErrors } from '../components/Dialog.tsx';
import { PushPanel } from '../components/PushPanel.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useAuth, useMe } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { BrandSide } from './Login.tsx';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';
import { roleName } from './manage/Users.tsx';

/** Setting up the authenticator app: scan, then prove it works with one code. */
export function TwoStepSetup({ onDone }: { onDone: (me: Me) => void }) {
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [svg, setSvg] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const start = async () => {
    setBusy(true); setErrors([]);
    try { setSetup(await api<{ secret: string; uri: string }>('POST', '/auth/two-step/start')); } catch (err) { setErrors([err instanceof ApiError ? err.message : t('loadFailed')]); } finally { setBusy(false); }
  };
  useEffect(() => {
    if (!setup) return;
    QRCode.toString(setup.uri, { type: 'svg', errorCorrectionLevel: 'M', margin: 1, color: { dark: '#000000', light: '#FFFFFF' } }).then(setSvg).catch(() => setSvg(''));
  }, [setup]);

  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    const c = code.replace(/\s/g, '');
    if (!/^\d{6}$/.test(c)) { setErrors([t('codeMissing')]); return; }
    setBusy(true); setErrors([]);
    try { onDone(await api<Me>('POST', '/auth/two-step/confirm', { code: c })); } catch (err) { setErrors([err instanceof ApiError ? err.message : t('loadFailed')]); setCode(''); } finally { setBusy(false); }
  };

  if (!setup) {
    return (
      <div className="form">
        <FormErrors errors={errors} />
        <p style={{ margin: 0 }}>{t('twoStepStep1')}</p>
        <div><button className="btn btn-primary" type="button" onClick={() => void start()} disabled={busy}>{t('twoStepSetUp')}</button></div>
      </div>
    );
  }
  // Groups of four make the key easier to type by hand.
  const key = setup.secret.replace(/(.{4})/g, '$1 ').trim();
  return (
    <form className="form" onSubmit={confirm} noValidate>
      <FormErrors errors={errors} />
      <ol className="steps">
        <li>{t('twoStepStep1')}</li>
        <li>
          {t('twoStepStep2')}
          {svg ? <div className="qr-box" role="img" aria-label="QR code for the authenticator app" dangerouslySetInnerHTML={{ __html: svg }} /> : <div className="skeleton" style={{ width: 200, height: 200 }} />}
          <p className="hint muted" style={{ margin: '6px 0 0' }}>{t('twoStepCantScan')}</p>
          <p className="mono secret-key">{key}</p>
        </li>
        <li>
          <label htmlFor="setup-code">{t('twoStepStep3')}</label>
          <input id="setup-code" className="input mono code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} />
        </li>
      </ol>
      <div><button className="btn btn-primary" type="submit" disabled={busy}>{busy ? t('codeChecking') : t('twoStepConfirm')}</button></div>
    </form>
  );
}

/** Shown after sign-in when an Admin made the second step compulsory; nothing else opens until it is set up. */
export function TwoStepRequired() {
  const { refresh, logout } = useAuth();
  const navigate = useNavigate();
  return (
    <div className="login">
      <BrandSide />
      <main className="login-main" id="main">
        <div className="login-form">
          <h2>{t('twoStepRequiredTitle')}</h2>
          <p className="muted" style={{ margin: 0 }}>{t('twoStepRequiredIntro')}</p>
          <TwoStepSetup onDone={(me) => { refresh(me); navigate('/', { replace: true }); }} />
          <button className="btn btn-quiet" type="button" onClick={() => void logout()}>{t('signOut')}</button>
        </div>
      </main>
    </div>
  );
}

export function Profile() {
  const me = useMe();
  const { refresh } = useAuth();
  const sessionsQ = useLoad<{ sessions: SessionDto[] }>('/auth/sessions');
  const [flash, setFlash] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [settingUp, setSettingUp] = useState(false);
  const [turningOff, setTurningOff] = useState(false);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);

  const turnOff = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setErrors([]);
    try { refresh(await api<Me>('POST', '/auth/two-step/remove', { password })); setFlash(t('twoStepRemoved')); setTurningOff(false); } catch (err) { setErrors([err instanceof ApiError ? err.message : t('loadFailed')]); } finally { setBusy(false); setPassword(''); }
  };
  const signOutOthers = async () => {
    setBusy(true); setErrors([]);
    try { const r = await api<{ signedOut: number }>('POST', '/auth/sessions/sign-out-others'); setFlash(t('sessionsSignedOut', { n: r.signedOut })); sessionsQ.reload(); } catch (err) { setErrors([err instanceof ApiError ? err.message : t('loadFailed')]); } finally { setBusy(false); }
  };

  const sessions = sessionsQ.data?.sessions ?? [];
  return (
    <>
      <PageHead title={t('profileTitle')} lede={t('profileLede')} />
      <Flash text={flash} />
      <FormErrors errors={errors} />
      <div className="profile-grid">
        <section className="panel panel-body">
          <h2>{t('profileDetails')}</h2>
          <dl className="kv">
            <div><dt>{t('fName')}</dt><dd>{me.name}</dd></div>
            <div><dt>{t('fEmail')}</dt><dd>{me.email}</dd></div>
            {me.phone && <div><dt>{t('fPhone')}</dt><dd className="mono">{me.phone}</dd></div>}
            <div><dt>{t('fRole')}</dt><dd>{roleName(me.role)}{me.vendor ? `, ${me.vendor}` : ''} <Link to="/roles">{t('rolesPageLink')}</Link></dd></div>
          </dl>
          <p className="hint muted">{t('profileDetailsHint')}</p>
          <h2 style={{ marginTop: 20 }}>{t('profilePassword')}</h2>
          <Link className="btn" to="/change-password">{t('profileChangePassword')}</Link>
        </section>

        <section className="panel panel-body">
          <h2>{t('twoStepTitle')}</h2>
          <p><b>{me.twoStep ? t('twoStepIsOn') : t('twoStepOff')}</b></p>
          {me.twoStep && !turningOff && <button className="btn" type="button" onClick={() => setTurningOff(true)}>{t('twoStepTurnOff')}</button>}
          {me.twoStep && turningOff && (
            <form className="form" onSubmit={turnOff} noValidate>
              <div className="field">
                <label htmlFor="off-pw">{t('twoStepPasswordToOff')}</label>
                <input id="off-pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div className="toolbar"><button className="btn" type="button" onClick={() => setTurningOff(false)}>{t('cancel')}</button><button className="btn btn-danger" type="submit" disabled={busy}>{t('twoStepTurnOff')}</button></div>
            </form>
          )}
          {!me.twoStep && (settingUp
            ? <TwoStepSetup onDone={(m) => { refresh(m); setSettingUp(false); setFlash(t('twoStepDone')); }} />
            : <button className="btn btn-primary" type="button" onClick={() => setSettingUp(true)}>{t('twoStepSetUp')}</button>)}
        </section>
      </div>

      <PushPanel />

      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="sess-title">
        <div className="panel-head"><h2 id="sess-title">{t('sessionsTitle')}</h2>
          {sessions.length > 1 && <button className="btn" onClick={() => void signOutOthers()} disabled={busy}>{t('sessionsSignOutOthers')}</button>}
        </div>
        {sessionsQ.error ? <LoadError error={sessionsQ.error} onRetry={sessionsQ.reload} /> : !sessionsQ.data ? <Loading /> : (
          <ul className="sess-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <b>{s.device ?? 'Browser'}</b>{s.current && <> <span className="tag">{t('sessionsThis')}</span></>}
                <small>{t('sessionsSince', { when: formatDateTime(s.createdAt) })}, {t('sessionsLast', { when: formatDateTime(s.lastUsedAt) })}{s.ip ? ` · ${s.ip}` : ''}</small>
              </li>
            ))}
            {sessions.length <= 1 && <li className="muted">{t('sessionsOnlyThis')}</li>}
          </ul>
        )}
      </section>
    </>
  );
}
