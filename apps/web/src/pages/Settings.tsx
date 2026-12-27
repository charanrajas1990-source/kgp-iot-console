import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { formatDateTime, istMonthKey, type RetentionPlan, type Role, type TariffDto, type SettingsDto, type SettingsInput } from '@kgp/shared';
import { setOrg } from '../lib/org.ts';
import type { StringKey } from '../lib/strings.ts';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { t } from '../lib/strings.ts';
import { tariffSummary } from '../components/BillingParts.tsx';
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

  const saved = (n: SettingsDto) => { q.setData(n); setOrg(n.organisation); setFlash(t('settingsSaved')); };
  const change = async (input: SettingsInput) => {
    setBusy(true); setError(''); setFlash('');
    try { saved(await api<SettingsDto>('PUT', '/settings', input)); } catch (e) { setError(e instanceof ApiError ? e.all.join(' ') : t('loadFailed')); } finally { setBusy(false); }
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
      <div className="settings-page">
      <OrgForm s={s} onSaved={saved} />
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-email">
        <div className="panel-head"><h2 id="st-email">{t('settingsEmailTitle')}</h2></div>
        <div className="panel-body" style={{ display: 'grid', gap: 14 }}>
          <dl className="facts">
            <dt>{t('settingsEmailWay')}</dt><dd>{way}</dd>
            <dt>{t('settingsSender')}</dt><dd className="mono">{s.email.from}</dd>
          </dl>
          {s.email.problem && <div className={s.email.transport === 'outbox' ? 'info-box' : 'warn-box'}>{s.email.problem}</div>}
          <label className="check">
            <input type="checkbox" checked={s.alertEmails} disabled={busy} onChange={(e) => void change({ alertEmails: e.target.checked })} aria-describedby="st-ae-h" /> {t('settingsAlertEmails')}
          </label>
          <span className="hint" id="st-ae-h" style={{ marginTop: -8 }}>{t('settingsAlertEmailsHint')}</span>
          <fieldset className="check-set">
            <legend>{t('setAlertsTo')}</legend>
            {(['Admin', 'Vendor', 'Operator'] as const).map((r) => (
              <label key={r} className="check"><input type="checkbox" checked={s.alertRoles.includes(r)} disabled={busy}
                onChange={(e) => void change({ alertRoles: e.target.checked ? [...s.alertRoles, r] : s.alertRoles.filter((x: Role) => x !== r) })} /> {t(`setAlertsTo${r}`)}</label>
            ))}
            <span className="hint">{t('setAlertsToHint')}</span>
          </fieldset>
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
            <input type="checkbox" checked={s.requireTwoStep} disabled={busy} onChange={(e) => void change({ requireTwoStep: e.target.checked })} aria-describedby="st-2s-h" /> {t('setRequireTwoStep')}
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
      <BrokerForm s={s} onSaved={saved} />
      <KeepForm s={s} onSaved={saved} />
      {me.features.billing && <><TariffPanel /><SellerForm s={s} onSaved={saved} /></>}
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-more">
        <div className="panel-head"><h2 id="st-more">{t('setMore')}</h2></div>
        <div className="panel-body toolbar">
          <Link className="btn" to="/settings/types">{t('setTypes')}</Link>
          <Link className="btn" to="/settings/intervals">{t('navIntervals')}</Link>
          <Link className="btn" to="/alerts/rules">{t('setRules')}</Link>
          <Link className="btn" to="/manage/sites">{t('navSites')}</Link>
        </div>
      </section>
      </div>
    </>
  );
}

/** The tariff in force, as in the prototype's settings. It is changed on the Billing page, always from the 1st of a month. */
function TariffPanel() {
  const q = useLoad<{ tariffs: TariffDto[] }>('/tariffs');
  const first = `${istMonthKey(new Date())}-01`;
  const now = [...(q.data?.tariffs ?? [])].filter((x) => x.effectiveFrom <= first).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="st-tariff">
      <div className="panel-head"><h2 id="st-tariff">{t('stTariffTitle')}</h2><p>{t('stTariffText')}</p></div>
      <div className="panel-body" style={{ display: 'grid', gap: 12, justifyItems: 'start' }}><p>{now ? tariffSummary(now) : '—'}</p><Link className="btn" to="/billing">{t('stTariffChange')}</Link></div>
    </section>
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
    try { onSaved(await api<SettingsDto>('PUT', '/settings', { seller: v })); } catch (e) { setErrors(e instanceof ApiError ? e.all : [t('loadFailed')]); } finally { setBusy(false); }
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

/** One settings section with its own Save button and its own errors. */
function Section({ id, title, lede, onSave, disabled, children }: { id: string; title: string; lede?: string; onSave: () => Promise<void>; disabled?: boolean; children: ReactNode }) {
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby={id}>
      <div className="panel-head"><h2 id={id}>{title}</h2>{lede && <p>{lede}</p>}</div>
      <form className="panel-body" style={{ display: 'grid', gap: 12, maxWidth: 560 }} noValidate onSubmit={(e) => {
        e.preventDefault();
        setBusy(true); setErrors([]);
        onSave().catch((err: unknown) => setErrors(err instanceof ApiError ? err.all : [t('loadFailed')])).finally(() => setBusy(false));
      }}>
        <FormErrors errors={errors} />
        {children}
        <div><button className="btn btn-primary" disabled={busy || disabled}>{busy ? t('saving') : t('setSave')}</button></div>
      </form>
    </section>
  );
}

const zones = () => [...new Set(['Asia/Kolkata', ...Intl.supportedValuesOf('timeZone')])].filter((z) => z !== 'Asia/Calcutta');

function OrgForm({ s, onSaved }: { s: SettingsDto; onSaved: (n: SettingsDto) => void }) {
  const [name, setName] = useState(s.organisation.name);
  const [timeZone, setZone] = useState(s.organisation.timeZone);
  const [logoError, setLogoError] = useState('');
  const logo = async (file: File | null) => {
    setLogoError('');
    if (file && file.size > 200 * 1024) { setLogoError(t('setLogoTooBig')); return; }
    try {
      const data = file && await new Promise<string>((ok, fail) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] ?? ''); r.onerror = () => fail(r.error); r.readAsDataURL(file); });
      onSaved(await api<SettingsDto>('PUT', '/settings/logo', { data }));
    } catch (e) { setLogoError(e instanceof ApiError ? e.all.join(' ') : t('loadFailed')); }
  };
  return (
    <Section id="st-org" title={t('setOrgTitle')} onSave={async () => onSaved(await api<SettingsDto>('PUT', '/settings', { organisation: { name, timeZone } }))}>
      <div className="field"><label htmlFor="og-name">{t('setOrgName')}</label><input id="og-name" className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><label htmlFor="og-zone">{t('setZone')}</label>
        <select id="og-zone" className="select" value={timeZone} onChange={(e) => setZone(e.target.value)} aria-describedby="og-zone-h">{zones().map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}</select>
        <span className="hint" id="og-zone-h">{t('setZoneHint')}</span></div>
      <div className="field">
        <label htmlFor="og-logo">{t('setLogo')}</label>
        <div className="toolbar">
          {s.organisation.logo && <img className="org-logo" src={s.organisation.logo} width={44} height={44} alt={t('setLogo')} />}
          <input id="og-logo" className="input" style={{ width: 'auto', maxWidth: '100%' }} type="file" accept="image/png,image/jpeg,image/webp" aria-describedby="og-logo-h" onChange={(e) => { const f = e.target.files?.[0]; if (f) void logo(f); e.target.value = ''; }} />
          {s.organisation.logo && <button type="button" className="btn" onClick={() => void logo(null)}>{t('setLogoRemove')}</button>}
        </div>
        <span className="hint" id="og-logo-h">{t('setLogoHint')}</span>
        {logoError && <div className="error-box" role="alert">{logoError}</div>}
      </div>
    </Section>
  );
}

function BrokerForm({ s, onSaved }: { s: SettingsDto; onSaved: (n: SettingsDto) => void }) {
  const [host, setHost] = useState(s.broker.host);
  const [port, setPort] = useState(String(s.broker.port));
  return (
    <Section id="st-broker" title={t('setBrokerTitle')} onSave={async () => onSaved(await api<SettingsDto>('PUT', '/settings', { broker: { host, port: Number(port) || 0 } }))}>
      <dl className="facts">
        <dt>{t('setBrokerState')}</dt><dd>{t(`setBroker${s.broker.connection}` as StringKey)}</dd>
        <dt>{t('setBrokerLast')}</dt><dd>{s.broker.lastMessageAt ? formatDateTime(s.broker.lastMessageAt) : t('setBrokerNone')}</dd>
      </dl>
      {s.broker.placeholder && <div className="warn-box">{t('setBrokerPlaceholder')}</div>}
      <div className="field"><label htmlFor="br-host">{t('setBrokerHost')}</label><input id="br-host" className="input mono" maxLength={253} autoComplete="off" value={host} onChange={(e) => setHost(e.target.value)} aria-describedby="br-host-h" /><span className="hint" id="br-host-h">{t('setBrokerHint')}</span></div>
      <div className="field"><label htmlFor="br-port">{t('setBrokerPort')}</label><input id="br-port" className="input mono" inputMode="numeric" maxLength={5} value={port} onChange={(e) => setPort(e.target.value)} /></div>
    </Section>
  );
}

const KEEP: [keyof RetentionPlan, StringKey][] = [['readingsDays', 'setKeepReadings'], ['summariesMonths', 'setKeepSummaries'], ['alertsMonths', 'setKeepAlerts'], ['messagesMonths', 'setKeepMessages']];

function KeepForm({ s, onSaved }: { s: SettingsDto; onSaved: (n: SettingsDto) => void }) {
  const [v, setV] = useState(() => Object.fromEntries(KEEP.map(([k]) => [k, String(s.retention[k])])) as Record<keyof RetentionPlan, string>);
  const [sure, setSure] = useState(false);
  const shorter = KEEP.some(([k]) => Number(v[k]) < s.retention[k]);
  return (
    <Section id="st-keep" title={t('setKeepTitle')} lede={t('setKeepLede')} disabled={shorter && !sure}
      onSave={async () => { onSaved(await api<SettingsDto>('PUT', '/settings', { retention: Object.fromEntries(KEEP.map(([k]) => [k, Number(v[k]) || 0])) })); setSure(false); }}>
      {KEEP.map(([k, label]) => <div key={k} className="field"><label htmlFor={`kp-${k}`}>{t(label)}</label><input id={`kp-${k}`} className="input" inputMode="numeric" maxLength={4} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></div>)}
      {shorter && <div className="warn-box"><p style={{ margin: '0 0 8px' }}>{t('setKeepWarn')}</p><label className="check" style={{ whiteSpace: 'normal' }}><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> {t('setKeepConfirm')}</label></div>}
    </Section>
  );
}
