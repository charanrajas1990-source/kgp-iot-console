import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import type { AuthOptions } from '@kgp/shared';
import { LogoMark } from '../components/Logo.tsx';
import { api, ApiError, prepareSealing } from '../lib/api.ts';
import { setOrg, useOrg } from '../lib/org.ts';
import { useAuth } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';

/** A quiet line motif for the brand panel: two lines with stations, like the Overview diagram. */
function LineMotif() {
  return (
    <svg className="login-lines" width="420" height="220" viewBox="0 0 420 220" aria-hidden>
      <path d="M0 60H420" stroke="currentColor" strokeWidth="2" />
      <path d="M0 150H420" stroke="currentColor" strokeWidth="2" strokeDasharray="7 6" />
      <path d="M40 20V200" stroke="currentColor" strokeWidth="2" />
      {[100, 170, 250, 330].map((x) => <circle key={x} cx={x} cy={60} r="6" fill="currentColor" />)}
      {[130, 210, 290, 370].map((x) => <circle key={x} className="hollow" cx={x} cy={150} r="6" stroke="currentColor" strokeWidth="2" />)}
      <rect x="34" y="54" width="12" height="12" fill="currentColor" />
      <rect x="34" y="144" width="12" height="12" fill="currentColor" />
    </svg>
  );
}

export function BrandSide() {
  useOrg();
  return (
    <div className="login-side">
      <div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <LogoMark size={40} />
          <span className="brand-title">{t('appName')}</span>
        </div>
        <h1>{t('appSub')}</h1>
        <p>{t('loginIntro')}</p>
      </div>
      <LineMotif />
      <p className="side-foot">{t('loginFooter')}</p>
    </div>
  );
}

export function Login() {
  const { login, secondStep } = useAuth();
  const [challenge, setChallenge] = useState('');
  const [code, setCode] = useState('');
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const errRef = useRef<HTMLDivElement>(null);
  const [byEmail, setByEmail] = useState<boolean | null>(null);
  useEffect(() => { prepareSealing(); api<AuthOptions>('GET', '/auth/options').then((o) => { setOrg(o.org); setByEmail(o.passwordResetByEmail); }).catch(() => setByEmail(false)); }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // The button is always available; an empty field gets a clear message instead of a dead button.
    if (!email.trim() || !password) {
      setError(t('loginMissing'));
      setTimeout(() => errRef.current?.focus(), 0);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const me = await login(email, password);
      if ('challenge' in me) { setChallenge(me.challenge); setPassword(''); return; }
      done(me);
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'NETWORK' ? t('offlineLogin') : err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
      setPassword('');
      setTimeout(() => errRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  };

  const done = (me: { mustChangePassword: boolean; mustSetUpTwoStep: boolean }) => {
    const to = (location.state as { from?: string } | null)?.from;
    navigate(me.mustChangePassword ? '/change-password' : me.mustSetUpTwoStep ? '/two-step-setup' : to && to.startsWith('/') ? to : '/', { replace: true });
  };

  const submitCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(code.replace(/\s/g, ''))) { setError(t('codeMissing')); setTimeout(() => errRef.current?.focus(), 0); return; }
    setBusy(true); setError('');
    try {
      done(await secondStep(challenge, code.replace(/\s/g, '')));
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'NETWORK' ? t('offlineLogin') : err instanceof ApiError ? err.message : 'Could not sign in. Try again.');
      setCode('');
      setTimeout(() => errRef.current?.focus(), 0);
    } finally { setBusy(false); }
  };

  if (challenge) {
    return (
      <div className="login">
        <BrandSide />
        <main className="login-main" id="main">
          <form className="login-form" onSubmit={submitCode} noValidate>
            <h2>{t('codeTitle')}</h2>
            <p className="muted" style={{ margin: 0 }}>{t('codeIntro')}</p>
            {error && <div className="error-box" role="alert" tabIndex={-1} ref={errRef}>{error}</div>}
            <div className="field">
              <label htmlFor="code">{t('codeLabel')}</label>
              <input id="code" className="input mono code-input" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} aria-invalid={Boolean(error)} autoFocus />
            </div>
            <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? t('codeChecking') : t('codeCheck')}</button>
            <button className="btn btn-quiet" type="button" onClick={() => { setChallenge(''); setCode(''); setError(''); }}>{t('codeBack')}</button>
          </form>
        </main>
      </div>
    );
  }

  return (
    <div className="login">
      <BrandSide />
      <main className="login-main" id="main">
        <form className="login-form" onSubmit={submit} noValidate>
          <h2>{t('loginTitle')}</h2>
          {error && <div className="error-box" role="alert" tabIndex={-1} ref={errRef}>{error}</div>}
          <div className="field">
            <label htmlFor="email">{t('email')}</label>
            <input id="email" className="input" type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-invalid={Boolean(error)} autoFocus />
          </div>
          <div className="field">
            <label htmlFor="password">{t('password')}</label>
            <div className="pw-wrap">
              <input id="password" className="input" type={show ? 'text' : 'password'} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} aria-invalid={Boolean(error)} />
              <button type="button" className="pw-toggle" onClick={() => setShow(!show)} aria-pressed={show} aria-controls="password">{show ? t('hidePassword') : t('showPassword')}</button>
            </div>
          </div>
          <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? t('signingIn') : t('signIn')}</button>
          {byEmail === true && <p style={{ fontSize: 15.5, margin: 0 }}><Link to="/forgot-password">{t('forgotLink')}</Link></p>}
          {byEmail === false && <p className="muted" style={{ fontSize: 15.5 }}>{t('forgotHelp')}</p>}
        </form>
      </main>
    </div>
  );
}

export function ChangePassword() {
  const { changePassword, logout } = useAuth();
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) { setError(t('passwordsDiffer')); return; }
    setBusy(true);
    setError('');
    try {
      await changePassword(current, next);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the password. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <BrandSide />
      <main className="login-main" id="main">
        <form className="login-form" onSubmit={submit} noValidate>
          <h2>{t('changeTitle')}</h2>
          <p>{t('changeIntro')}</p>
          {error && <div className="error-box" role="alert">{error}</div>}
          <div className="field"><label htmlFor="cur">{t('currentPassword')}</label><input id="cur" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></div>
          <div className="field">
            <label htmlFor="new">{t('newPassword')}</label>
            <input id="new" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required aria-describedby="new-hint" />
            <span className="hint" id="new-hint">{t('newPasswordHint')}</span>
          </div>
          <div className="field"><label htmlFor="again">{t('confirmPassword')}</label><input id="again" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></div>
          <button className="btn btn-primary" type="submit" disabled={busy || !current || !next || !confirm}>{t('savePassword')}</button>
          <button className="btn btn-quiet" type="button" onClick={() => void logout()}>{t('signOut')}</button>
        </form>
      </main>
    </div>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setError('Enter the email address you sign in with.'); return; }
    setBusy(true); setError('');
    try { await api('POST', '/auth/forgot', { email: email.trim() }); setSent(email.trim()); } catch (err) { setError(err instanceof ApiError ? err.message : t('loadFailed')); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <BrandSide />
      <main className="login-main" id="main">
        <form className="login-form" onSubmit={submit} noValidate>
          <h2>{t('forgotTitle')}</h2>
          {sent ? <div className="ok-box" role="status">{t('forgotSent', { email: sent })}</div> : (
            <>
              <p>{t('forgotLede')}</p>
              {error && <div className="error-box" role="alert">{error}</div>}
              <div className="field">
                <label htmlFor="f-email">{t('email')}</label>
                <input id="f-email" className="input" type="email" autoComplete="username" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
              </div>
              <button className="btn btn-primary" type="submit" disabled={busy || !email}>{t('forgotSend')}</button>
            </>
          )}
          <p style={{ fontSize: 15.5, margin: 0 }}><Link to="/login">{t('forgotBack')}</Link></p>
        </form>
      </main>
    </div>
  );
}

export function ResetPassword() {
  // The token is in the URL fragment, which browsers never send to servers or put in logs.
  const [token] = useState(() => window.location.hash.slice(1));
  useEffect(() => { if (window.location.hash) history.replaceState(null, '', window.location.pathname); }, []);
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) { setError(t('passwordsDiffer')); return; }
    setBusy(true); setError('');
    try { await api('POST', '/auth/reset', { token, newPassword: next }); setDone(true); } catch (err) { setError(err instanceof ApiError ? err.message : t('loadFailed')); } finally { setBusy(false); }
  };
  return (
    <div className="login">
      <BrandSide />
      <main className="login-main" id="main">
        <form className="login-form" onSubmit={submit} noValidate>
          <h2>{t('resetOwnTitle')}</h2>
          {done ? <div className="ok-box" role="status">{t('resetDone')}</div> : !token ? <div className="error-box" role="alert">{t('resetNoToken')}</div> : (
            <>
              <p>{t('resetLede')}</p>
              {error && <div className="error-box" role="alert">{error}</div>}
              <div className="field"><label htmlFor="r-new">{t('newPassword')}</label><input id="r-new" className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} autoFocus /></div>
              <div className="field"><label htmlFor="r-again">{t('confirmPassword')}</label><input id="r-again" className="input" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} /></div>
              <button className="btn btn-primary" type="submit" disabled={busy || !next || !confirm}>{t('resetSave')}</button>
            </>
          )}
          <p style={{ fontSize: 15.5, margin: 0 }}><Link to={done ? '/login' : '/forgot-password'}>{done ? t('signIn') : t('forgotTitle')}</Link></p>
        </form>
      </main>
    </div>
  );
}
