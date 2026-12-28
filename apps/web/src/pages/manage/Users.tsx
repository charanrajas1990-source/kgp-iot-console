import { useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { formatDateTime, ROLES, sameVendor, type ApprovalDto, type Confirmation, type OneTimePassword, type Role, type UserDto, type UserFormOptions } from '@kgp/shared';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Dialog, FormErrors } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { RolePermissions } from '../../components/RolePermissions.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { useMe } from '../../lib/auth.tsx';
import { useApprovalSent } from '../../lib/approvals.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './common.tsx';

type Draft = {
  id?: string; name: string; email: string; phone: string; role: Role; vendor: string;
  all: boolean; sites: string[]; devices: string[]; alertEmails: boolean;
};
export const roleHint: Record<Role, string> = { Admin: t('roleAdminHint'), Vendor: t('roleVendorHint'), Operator: t('roleOperatorHint'), Viewer: t('roleViewerHint') };
export const roleName = (r: Role) => (r === 'Operator' ? t('roleOperatorName') : r);

export function Users() {
  const me = useMe();
  const usersQ = useLoad<{ users: UserDto[] }>('/manage/users');
  const optsQ = useLoad<UserFormOptions>('/manage/users/options');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const sent = useApprovalSent();
  const [otp, setOtp] = useState<OneTimePassword | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'off' | 'reset' | 'twostep'; user: UserDto } | null>(null);
  const [flash, setFlash] = useState('');
  const [pageError, setPageError] = useState('');
  const [copied, setCopied] = useState('');
  const [q, setQ] = useState('');
  const [roleF, setRoleF] = useState<Role | ''>('');
  const [statusF, setStatusF] = useState<'' | 'active' | 'off'>('');

  const opts = optsQ.data;
  const siteName = (id: string) => opts?.sites.find((s) => s.id === id)?.name ?? id;
  const deviceName = (id: string) => opts?.devices.find((d) => d.id === id)?.name ?? id;
  const isAdmin = me.role === 'Admin';

  const open = (u?: UserDto) => {
    setErrors([]);
    setDraft(u
      ? { id: u.id, name: u.name, email: u.email, phone: u.phone ?? '', role: u.role, vendor: u.vendor ?? '', all: u.siteIds === '*', sites: u.siteIds === '*' ? [] : u.siteIds, devices: u.deviceIds, alertEmails: u.alertEmails }
      : { name: '', email: '', phone: '', role: isAdmin ? 'Viewer' : 'Operator', vendor: opts?.fixedVendor ?? '', all: false, sites: [], devices: [], alertEmails: true });
  };

  const bodyOf = (d: Draft) => {
    const scoped = d.role === 'Operator' || d.role === 'Viewer';
    return {
      name: d.name, phone: d.phone, role: d.role,
      siteIds: d.role === 'Admin' || (scoped && d.all) ? '*' : scoped ? d.sites : [],
      deviceIds: scoped ? d.devices : [],
      ...(d.role === 'Vendor' || d.role === 'Operator' ? { vendor: d.vendor } : {}),
      alertEmails: d.alertEmails,
    };
  };
  /** A new person or another role needs a password and a reason, and a second person's yes. */
  const store = async (d: Draft, confirm?: Confirmation) => {
    if (d.id) {
      const r = await api<{ approval?: ApprovalDto }>('PUT', `/manage/users/${d.id}`, { ...bodyOf(d), ...(confirm ? { confirm } : {}) });
      if (sent(r)) return;
      setFlash(t('userSaved'));
    } else {
      const r = await api<OneTimePassword & { approval?: ApprovalDto }>('POST', '/manage/users', { ...bodyOf(d), email: d.email, confirm });
      if (sent(r)) return;
      setOtp(r);
      setFlash(t('userAdded'));
    }
    setAsking(false); setDraft(null);
    usersQ.reload();
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    if (!draft.id || users.find((u) => u.id === draft.id)?.role !== draft.role) {
      const missing = [...(draft.name.trim() ? [] : [t('userNameMissing')]), ...(draft.id || /^\S+@\S+\.\S+$/.test(draft.email.trim()) ? [] : [t('userEmailMissing')])];
      setErrors(missing);
      if (!missing.length) setAsking(true);
      return;
    }
    setBusy(true); setErrors([]);
    try { await store(draft); } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); } finally { setBusy(false); }
  };

  const act = async () => {
    if (!confirm) return;
    setBusy(true); setPageError('');
    const { kind, user } = confirm;
    try {
      if (kind === 'reset') setOtp(await api<OneTimePassword>('POST', `/manage/users/${user.id}/reset-password`));
      else if (kind === 'twostep') await api('POST', `/manage/users/${user.id}/reset-two-step`);
      else await api('POST', `/manage/users/${user.id}/${user.disabled ? 'enable' : 'disable'}`);
      setFlash(kind === 'reset' ? '' : kind === 'twostep' ? `${user.name}: ${t('twoStepRemoved')}` : `${user.name}: ${user.disabled ? t('accountActive') : t('accountOff')}.`);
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

  const users = usersQ.data?.users ?? [];
  const counts = useMemo(() => Object.fromEntries(ROLES.map((r) => [r, users.filter((u) => u.role === r && !u.disabled).length])) as Record<Role, number>, [users]);
  const needle = q.trim().toLowerCase();
  const shown = users
    .filter((u) => !roleF || u.role === roleF)
    .filter((u) => !statusF || (statusF === 'off' ? u.disabled : !u.disabled))
    .filter((u) => !needle || [u.name, u.email, u.phone, u.vendor].some((v) => (v ?? '').toLowerCase().includes(needle)));

  const reaches = (u: UserDto) => {
    if (u.role === 'Admin') return t('allSitesWord');
    if (u.role === 'Vendor') return u.vendor ? `${u.vendor}: every device` : '—';
    const parts = [u.siteIds === '*' ? t('allSitesWord') : u.siteIds.map(siteName).join(', '), u.deviceIds.map(deviceName).join(', ')].filter(Boolean);
    return parts.join(' + ') || '—';
  };

  // Devices offered in the form: only the chosen company's, when one is set.
  const deviceChoices = (opts?.devices ?? []).filter((d) => !draft?.vendor.trim() || sameVendor(d.vendor, draft.vendor));
  const err = usersQ.error ?? optsQ.error;
  return (
    <>
      <PageHead title={t('usersTitle')} lede={t('usersLede')}
        actions={<button className="btn btn-primary" onClick={() => open()} disabled={!opts}><Icon name="plus" /> {t('addUser')}</button>} />
      <Flash text={flash} />
      {pageError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{pageError}</div>}
      {err ? <LoadError error={err} onRetry={() => { usersQ.reload(); optsQ.reload(); }} /> : !usersQ.data || !opts ? <Loading /> : (
        <>
          <div className="annunciator" role="group" aria-label={t('usersCountsLabel')} style={{ marginBottom: 16 }}>
            {(opts.roles as Role[]).map((r) => (
              <button key={r} type="button" className="ann ann-btn" aria-pressed={roleF === r} onClick={() => setRoleF(roleF === r ? '' : r)}>
                <b className="num">{counts[r]}</b><span>{roleName(r)}</span>
              </button>
            ))}
          </div>
          <RolePermissions />
          <section className="panel">
            <div className="filters" role="search" style={{ gridTemplateColumns: 'minmax(200px, 2fr) repeat(2, minmax(150px, 1fr))' }}>
              <div className="field">
                <label htmlFor="u-q">{t('search')}</label>
                <input id="u-q" className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('usersSearch')} autoComplete="off" />
              </div>
              <div className="field">
                <label htmlFor="u-role">{t('usersFilterRole')}</label>
                <select id="u-role" className="select" value={roleF} onChange={(e) => setRoleF(e.target.value as Role | '')}>
                  <option value="">{t('usersAnyRole')}</option>
                  {ROLES.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="u-status">{t('usersFilterStatus')}</label>
                <select id="u-status" className="select" value={statusF} onChange={(e) => setStatusF(e.target.value as '' | 'active' | 'off')}>
                  <option value="">{t('usersAnyStatus')}</option>
                  <option value="active">{t('accountActive')}</option>
                  <option value="off">{t('accountOff')}</option>
                </select>
              </div>
            </div>
            {shown.length === 0 ? <p className="empty">{t('usersNone')}</p> : (
              <table className="ltable">
                <caption className="sr-only">{t('usersTitle')}</caption>
                <thead><tr><th scope="col">{t('fName')}</th><th scope="col">{t('colRole')}</th><th scope="col">{t('colSites')}</th><th scope="col">{t('colAccount')}</th><th scope="col">{t('colLastSignIn')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
                <tbody>
                  {shown.map((u) => (
                    <tr key={u.id} className={u.disabled ? 'is-muted' : ''}>
                      <td className="primary-cell"><span className="avatar avatar-sm" aria-hidden>{[...u.name.trim()][0]?.toUpperCase()}</span> <b>{u.name}</b>{u.id === me.id && <> <span className="tag">{t('you')}</span></>}<small>{u.email}</small>{u.phone && <small className="mono">{u.phone}</small>}</td>
                      <td data-label={t('colRole')}>{roleName(u.role)}{u.vendor && <small>{u.vendor}</small>}</td>
                      <td data-label={t('colSites')}>{reaches(u)}</td>
                      <td data-label={t('colAccount')}>
                        {u.disabled ? t('accountOff') : u.mustChangePassword ? t('accountMustChange') : t('accountActive')}
                        {u.twoStep && <small>{t('twoStepOn')}</small>}
                      </td>
                      <td data-label={t('colLastSignIn')} className="mono">{u.lastSignInAt ? formatDateTime(u.lastSignInAt) : t('neverSignedIn')}</td>
                      <td className="actions">
                        {u.id !== me.id && (
                          <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                            <button className="btn" onClick={() => open(u)} aria-label={`${t('edit')} ${u.name}`}>{t('edit')}</button>
                            <button className="btn" onClick={() => setConfirm({ kind: 'reset', user: u })} aria-label={`${t('resetPassword')}: ${u.name}`}>{t('resetPassword')}</button>
                            {u.twoStep && <button className="btn" onClick={() => setConfirm({ kind: 'twostep', user: u })} aria-label={`${t('resetTwoStep')}: ${u.name}`}>{t('resetTwoStep')}</button>}
                            {u.disabled
                              ? <button className="btn" onClick={() => void turnOn(u)} aria-label={`${t('turnOn')}: ${u.name}`}>{t('turnOn')}</button>
                              : <button className="btn btn-danger" onClick={() => setConfirm({ kind: 'off', user: u })} aria-label={`${t('turnOff')}: ${u.name}`}>{t('turnOff')}</button>}
                          </div>
                        )}
                        {u.id === me.id && isAdmin && <div className="toolbar" style={{ justifyContent: 'flex-end' }}><button className="btn" onClick={() => open(u)} aria-label={`${t('edit')} ${u.name}`}>{t('edit')}</button></div>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </>
      )}

      <Dialog open={Boolean(draft)} title={draft?.id ? t('editUser', { name: draft.name }) : t('addUser')} onClose={() => setDraft(null)}
        footer={<><button className="btn" type="button" onClick={() => setDraft(null)}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="user-form" disabled={busy}>{busy ? t('saving') : draft?.id ? t('save') : t('addUser')}</button></>}>
        {draft && opts && (
          <form id="user-form" className="form" onSubmit={save} noValidate>
            <FormErrors errors={errors} />
            <div className="field"><label htmlFor="u-name">{t('fName')}</label><input id="u-name" className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={80} autoFocus autoComplete="off" /></div>
            <div className="field"><label htmlFor="u-email">{t('fEmail')}</label><input id="u-email" className="input" type="email" value={draft.email} readOnly={Boolean(draft.id)} onChange={(e) => setDraft({ ...draft, email: e.target.value })} maxLength={200} autoComplete="off" /></div>
            <div className="field">
              <label htmlFor="u-phone">{t('fPhone')}</label>
              <input id="u-phone" className="input" type="tel" inputMode="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} maxLength={20} autoComplete="off" aria-describedby="u-phone-h" />
              <p id="u-phone-h" className="hint muted">{t('fPhoneHint')}</p>
            </div>
            <fieldset className="choice-list">
              <legend>{t('fRole')}</legend>
              {(opts.roles as Role[]).map((r) => (
                <label key={r} className="choice">
                  <input type="radio" name="role" checked={draft.role === r} onChange={() => setDraft({ ...draft, role: r })} disabled={draft.id === me.id && r !== draft.role} />
                  <b>{roleName(r)}</b><small>{roleHint[r]}</small>
                </label>
              ))}
            </fieldset>
            {(draft.role === 'Vendor' || draft.role === 'Operator') && (
              opts.fixedVendor ? <p className="hint muted">{t('fVendorFixed', { name: opts.fixedVendor })}</p> : (
                <div className="field">
                  <label htmlFor="u-vendor">{t('fUserVendor')}</label>
                  <input id="u-vendor" className="input" list="u-vendors" value={draft.vendor} onChange={(e) => setDraft({ ...draft, vendor: e.target.value, devices: [] })} maxLength={80} autoComplete="off" aria-describedby="u-vendor-h" />
                  <datalist id="u-vendors">{opts.vendors.map((v) => <option key={v} value={v} />)}</datalist>
                  <p id="u-vendor-h" className="hint muted">{t('fVendorHint')}</p>
                </div>
              )
            )}
            {draft.role === 'Admin' && <p className="hint muted">{t('adminAllSites')}</p>}
            {draft.role === 'Vendor' && <p className="hint muted">{t('vendorAllDevices')}</p>}
            {(draft.role === 'Operator' || draft.role === 'Viewer') && (
              <>
                <fieldset className="choice-list">
                  <legend>{t('fSites')}</legend>
                  {isAdmin && <label className="check"><input type="checkbox" checked={draft.all} onChange={(e) => setDraft({ ...draft, all: e.target.checked })} /> {t('fAllSites')}</label>}
                  {!draft.all && (
                    <div className="check-grid">
                      {opts.sites.map((s) => (
                        <label key={s.id} className="check" style={{ fontWeight: 500 }}>
                          <input type="checkbox" checked={draft.sites.includes(s.id)} onChange={(e) => setDraft({ ...draft, sites: e.target.checked ? [...draft.sites, s.id] : draft.sites.filter((x) => x !== s.id) })} /> {s.name}
                        </label>
                      ))}
                    </div>
                  )}
                </fieldset>
                {!draft.all && (
                  <fieldset className="choice-list">
                    <legend>{t('fDevices')}</legend>
                    {deviceChoices.length === 0 ? <p className="hint muted">{t('fDevicesNone')}</p> : (
                      <div className="check-grid check-scroll">
                        {deviceChoices.filter((d) => !draft.sites.some((s) => siteName(s) === d.siteName)).map((d) => (
                          <label key={d.id} className="check" style={{ fontWeight: 500 }}>
                            <input type="checkbox" checked={draft.devices.includes(d.id)} onChange={(e) => setDraft({ ...draft, devices: e.target.checked ? [...draft.devices, d.id] : draft.devices.filter((x) => x !== d.id) })} />
                            <span>{d.name} <small className="muted">{d.siteName}</small></span>
                          </label>
                        ))}
                      </div>
                    )}
                  </fieldset>
                )}
              </>
            )}
            {me.features.email && (draft.role === 'Viewer'
              ? <p className="hint muted" style={{ margin: 0 }}>{t('userAlertEmailsViewer')}</p>
              : <label className="check" style={{ whiteSpace: 'normal' }}><input type="checkbox" checked={draft.alertEmails} onChange={(e) => setDraft({ ...draft, alertEmails: e.target.checked })} /> {t('userAlertEmails')}</label>)}
            {draft.id && <p className="hint muted" style={{ fontSize: 14.5 }}>{t('rightsChangeNote')}</p>}
          </form>
        )}
      </Dialog>

      <ConfirmDialog open={asking && Boolean(draft)} title={draft?.id ? t('userRoleConfirm', { name: draft.name, role: roleName(draft.role) }) : t('userAddConfirm', { name: draft?.name ?? '' })} action={draft?.id ? t('save') : t('addUser')}
        body={me.approvals ? <p style={{ margin: 0 }}>{t('apprWill')}</p> : undefined} onClose={() => setAsking(false)} onConfirm={(c) => store(draft!, c)} />

      <Dialog open={Boolean(confirm)} role="alertdialog" onClose={() => setConfirm(null)}
        title={confirm ? (confirm.kind === 'reset' ? t('resetTitle', { name: confirm.user.name }) : confirm.kind === 'twostep' ? t('resetTwoStepTitle', { name: confirm.user.name }) : t('turnOffTitle', { name: confirm.user.name })) : ''}
        footer={<><button className="btn" onClick={() => setConfirm(null)} autoFocus>{t('cancel')}</button><button className={`btn ${confirm?.kind === 'off' ? 'btn-danger' : 'btn-primary'}`} onClick={() => void act()} disabled={busy}>{confirm?.kind === 'reset' ? t('resetPassword') : confirm?.kind === 'twostep' ? t('resetTwoStep') : t('turnOff')}</button></>}>
        <p>{confirm?.kind === 'reset' ? t('resetBody') : confirm?.kind === 'twostep' ? t('resetTwoStepBody') : t('turnOffBody')}</p>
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
