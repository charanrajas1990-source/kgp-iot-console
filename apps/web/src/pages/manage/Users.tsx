import { useState, type FormEvent } from 'react';
import { formatDateTime, ROLES, type OneTimePassword, type Role, type SiteAdmin, type UserDto } from '@kgp/shared';
import { Dialog, FormErrors } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { useMe } from '../../lib/auth.tsx';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './common.tsx';

type Draft = { id?: string; name: string; email: string; role: Role; all: boolean; sites: string[]; alertEmails: boolean };
const roleHint: Record<Role, string> = { Admin: t('roleAdminHint'), Operator: t('roleOperatorHint'), Viewer: t('roleViewerHint') };

export function Users() {
  const me = useMe();
  const usersQ = useLoad<{ users: UserDto[] }>('/manage/users');
  const sitesQ = useLoad<{ sites: SiteAdmin[] }>('/manage/sites');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [otp, setOtp] = useState<OneTimePassword | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'off' | 'reset'; user: UserDto } | null>(null);
  const [flash, setFlash] = useState('');
  const [pageError, setPageError] = useState('');
  const [copied, setCopied] = useState('');

  const siteName = (id: string) => sitesQ.data?.sites.find((s) => s.id === id)?.name ?? id;
  const open = (u?: UserDto) => {
    setErrors([]);
    setDraft(u
      ? { id: u.id, name: u.name, email: u.email, role: u.role, all: u.siteIds === '*', sites: u.siteIds === '*' ? [] : u.siteIds, alertEmails: u.alertEmails }
      : { name: '', email: '', role: 'Viewer', all: false, sites: [], alertEmails: true });
  };

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    setBusy(true); setErrors([]);
    const siteIds = draft.role === 'Admin' || draft.all ? '*' : draft.sites;
    try {
      if (draft.id) {
        await api('PUT', `/manage/users/${draft.id}`, { name: draft.name, role: draft.role, siteIds, alertEmails: draft.alertEmails });
        setFlash(t('userSaved'));
      } else {
        setOtp(await api<OneTimePassword>('POST', '/manage/users', { name: draft.name, email: draft.email, role: draft.role, siteIds, alertEmails: draft.alertEmails }));
        setFlash(t('userAdded'));
      }
      setDraft(null);
      usersQ.reload();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally { setBusy(false); }
  };

  const act = async () => {
    if (!confirm) return;
    setBusy(true); setPageError('');
    const { kind, user } = confirm;
    try {
      if (kind === 'reset') setOtp(await api<OneTimePassword>('POST', `/manage/users/${user.id}/reset-password`));
      else await api('POST', `/manage/users/${user.id}/${user.disabled ? 'enable' : 'disable'}`);
      setFlash(kind === 'reset' ? '' : `${user.name}: ${user.disabled ? t('accountActive') : t('accountOff')}.`);
      usersQ.reload();
    } catch (err) {
      setPageError(err instanceof ApiError ? err.message : t('loadFailed'));
    } finally { setBusy(false); setConfirm(null); }
  };

  const turnOn = async (u: UserDto) => {
    setPageError('');
    try { await api('POST', `/manage/users/${u.id}/enable`); setFlash(`${u.name}: ${t('accountActive')}.`); usersQ.reload(); } catch (err) { setPageError(err instanceof ApiError ? err.message : t('loadFailed')); }
  };

  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(t('copied')); } catch { setCopied(t('copyFailed')); }
  };

  const err = usersQ.error ?? sitesQ.error;
  return (
    <>
      <PageHead title={t('usersTitle')} lede={t('usersLede')} actions={<button className="btn btn-primary" onClick={() => open()}><Icon name="plus" /> {t('addUser')}</button>} />
      <Flash text={flash} />
      {pageError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{pageError}</div>}
      {err ? <LoadError error={err} onRetry={() => { usersQ.reload(); sitesQ.reload(); }} /> : !usersQ.data || !sitesQ.data ? <Loading /> : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('usersTitle')}</caption>
            <thead><tr><th scope="col">{t('fName')}</th><th scope="col">{t('colRole')}</th><th scope="col">{t('colSites')}</th><th scope="col">{t('colAccount')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {usersQ.data.users.map((u) => (
                <tr key={u.id} className={u.disabled ? 'is-muted' : ''}>
                  <td className="primary-cell"><b>{u.name}</b>{u.id === me.id && <> <span className="tag">{t('you')}</span></>}<small>{u.email}</small></td>
                  <td data-label={t('colRole')}>{u.role}</td>
                  <td data-label={t('colSites')}>{u.siteIds === '*' ? t('allSitesWord') : u.siteIds.map(siteName).join(', ')}</td>
                  <td data-label={t('colAccount')}>
                    {u.disabled ? t('accountOff') : u.mustChangePassword ? t('accountMustChange') : t('accountActive')}
                    {u.passwordChangedAt && <small className="mono">Password set {formatDateTime(u.passwordChangedAt)}</small>}
                  </td>
                  <td className="actions">
                    <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn" onClick={() => open(u)} aria-label={`${t('edit')} ${u.name}`}>{t('edit')}</button>
                      {u.id !== me.id && <button className="btn" onClick={() => setConfirm({ kind: 'reset', user: u })} aria-label={`${t('resetPassword')}: ${u.name}`}>{t('resetPassword')}</button>}
                      {u.id !== me.id && (u.disabled
                        ? <button className="btn" onClick={() => void turnOn(u)} aria-label={`${t('turnOn')}: ${u.name}`}>{t('turnOn')}</button>
                        : <button className="btn btn-danger" onClick={() => setConfirm({ kind: 'off', user: u })} aria-label={`${t('turnOff')}: ${u.name}`}>{t('turnOff')}</button>)}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <Dialog open={Boolean(draft)} title={draft?.id ? t('editUser', { name: draft.name }) : t('addUser')} onClose={() => setDraft(null)}
        footer={<><button className="btn" type="button" onClick={() => setDraft(null)}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="user-form" disabled={busy}>{busy ? t('saving') : draft?.id ? t('save') : t('addUser')}</button></>}>
        {draft && sitesQ.data && (
          <form id="user-form" className="form" onSubmit={save} noValidate>
            <FormErrors errors={errors} />
            <div className="field"><label htmlFor="u-name">{t('fName')}</label><input id="u-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={80} autoFocus autoComplete="off" /></div>
            <div className="field"><label htmlFor="u-email">{t('fEmail')}</label><input id="u-email" className="input" type="email" value={draft.email} readOnly={Boolean(draft.id)} onChange={(e) => setDraft({ ...draft, email: e.target.value })} maxLength={200} autoComplete="off" /></div>
            <fieldset className="choice-list">
              <legend>{t('fRole')}</legend>
              {ROLES.map((r) => (
                <label key={r} className="choice">
                  <input type="radio" name="role" checked={draft.role === r} onChange={() => setDraft({ ...draft, role: r })} disabled={draft.id === me.id && r !== draft.role} />
                  <b>{r}</b><small>{roleHint[r]}</small>
                </label>
              ))}
            </fieldset>
            <fieldset className="choice-list">
              <legend>{t('fSites')}</legend>
              {draft.role === 'Admin' ? <p className="hint muted">{t('adminAllSites')}</p> : (
                <>
                  <label className="check"><input type="checkbox" checked={draft.all} onChange={(e) => setDraft({ ...draft, all: e.target.checked })} /> {t('fAllSites')}</label>
                  {!draft.all && (
                    <div className="check-grid">
                      {sitesQ.data.sites.map((s) => (
                        <label key={s.id} className="check" style={{ fontWeight: 500 }}>
                          <input type="checkbox" checked={draft.sites.includes(s.id)} onChange={(e) => setDraft({ ...draft, sites: e.target.checked ? [...draft.sites, s.id] : draft.sites.filter((x) => x !== s.id) })} /> {s.name}
                        </label>
                      ))}
                    </div>
                  )}
                </>
              )}
            </fieldset>
            {me.features.email && (draft.role === 'Viewer'
              ? <p className="hint muted" style={{ margin: 0 }}>{t('userAlertEmailsViewer')}</p>
              : <label className="check" style={{ whiteSpace: 'normal' }}><input type="checkbox" checked={draft.alertEmails} onChange={(e) => setDraft({ ...draft, alertEmails: e.target.checked })} /> {t('userAlertEmails')}</label>)}
            {draft.id && <p className="hint muted" style={{ fontSize: 14.5 }}>{t('rightsChangeNote')}</p>}
          </form>
        )}
      </Dialog>

      <Dialog open={Boolean(confirm)} role="alertdialog" onClose={() => setConfirm(null)}
        title={confirm ? (confirm.kind === 'reset' ? t('resetTitle', { name: confirm.user.name }) : t('turnOffTitle', { name: confirm.user.name })) : ''}
        footer={<><button className="btn" onClick={() => setConfirm(null)} autoFocus>{t('cancel')}</button><button className={`btn ${confirm?.kind === 'off' ? 'btn-danger' : 'btn-primary'}`} onClick={() => void act()} disabled={busy}>{confirm?.kind === 'reset' ? t('resetPassword') : t('turnOff')}</button></>}>
        <p>{confirm?.kind === 'reset' ? t('resetBody') : t('turnOffBody')}</p>
      </Dialog>

      <Dialog open={Boolean(otp)} role="alertdialog" onClose={() => { setOtp(null); setCopied(''); }} title={otp ? t('otpTitle', { name: otp.user.name }) : ''}
        footer={<><button className="btn" onClick={() => otp && void copy(otp.oneTimePassword)}>{t('copy')}</button><button className="btn btn-primary" onClick={() => { setOtp(null); setCopied(''); }}>{t('otpDone')}</button></>}>
        {otp && <>
          <p>{t('otpBody', { email: otp.user.email })}</p>
          <div className="otp" aria-label="One-time password">{otp.oneTimePassword}</div>
          <p role="status" className="hint muted">{copied}</p>
        </>}
      </Dialog>
    </>
  );
}
