import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { SiteAdmin } from '@kgp/shared';
import { Dialog, FormErrors } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { useMe } from '../../lib/auth.tsx';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './common.tsx';

type Editing = { id?: string; name: string; order: string; billingName?: string; billingAddress?: string; lat?: string; lng?: string } | null;

export function Sites() {
  const me = useMe();
  const { data, error, reload } = useLoad<{ sites: SiteAdmin[] }>('/manage/sites');
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<SiteAdmin | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState('');

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true); setErrors([]);
    try {
      const order = editing.order.trim() === '' ? undefined : Number(editing.order);
      const position = editing.lat?.trim() || editing.lng?.trim() ? { lat: Number(editing.lat), lng: Number(editing.lng) } : null;
      if (editing.id) await api('PUT', `/manage/sites/${editing.id}`, { name: editing.name, order: order ?? 0, position, ...(me.features.billing ? { billingName: editing.billingName ?? '', billingAddress: editing.billingAddress ?? '' } : {}) });
      else await api('POST', '/manage/sites', { name: editing.name, position, ...(order !== undefined ? { order } : {}) });
      setFlash(`${editing.name.trim()}: ${t('savedOk')}`);
      setEditing(null);
      reload();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally { setBusy(false); }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await api('DELETE', `/manage/sites/${removing.id}`);
      setFlash(`${removing.name}: removed.`);
      setRemoving(null);
      reload();
    } catch (err) {
      setRemoving(null);
      setFlash('');
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally { setBusy(false); }
  };

  return (
    <>
      <PageHead title={t('sitesTitle')} lede={t('sitesLede')}
        actions={<button className="btn btn-primary" onClick={() => { setErrors([]); setEditing({ name: '', order: '' }); }}><Icon name="plus" /> {t('addSite')}</button>} />
      <Flash text={flash} />
      {!editing && <FormErrors errors={errors} />}
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.sites.length === 0 ? (
        <div className="panel empty"><h3>{t('noSites')}</h3><p>{t('noSitesHint')}</p></div>
      ) : (
        <ul className="dcards site-cards" aria-label={t('sitesTitle')} style={{ marginTop: errors.length && !editing ? 16 : 0 }}>
          {data.sites.map((s) => (
            <li className="dcard site-card" key={s.id}>
              <span className="dcard-icon"><Icon name="pin" size={24} /></span>
              <div className="dcard-title">
                <h2><Link className="dcard-name" to={`/?site=${encodeURIComponent(s.id)}`}>{s.name}</Link></h2>
                <span className="dcard-sub num">{t(s.deviceCount === 1 ? 'siteDevice1' : 'siteDevices', { n: s.deviceCount })}</span>
              </div>
              <div className="site-acts">
                {s.deviceCount === 0 && <button className="btn btn-danger" onClick={() => { setErrors([]); setRemoving(s); }} aria-label={`${t('remove')} ${s.name}`}>{t('remove')}</button>}
                <button className="btn" onClick={() => { setErrors([]); setEditing({ id: s.id, name: s.name, order: String(s.order), billingName: s.billingName ?? '', billingAddress: s.billingAddress ?? '', lat: s.lat === undefined ? '' : String(s.lat), lng: s.lng === undefined ? '' : String(s.lng) }); }} aria-label={`${t('edit')} ${s.name}`}>{t('edit')}</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.sites.some((s) => s.deviceCount > 0) && <p className="hint muted" style={{ marginTop: 16 }}>{t('siteNotEmpty')}</p>}

      <Dialog open={Boolean(editing)} title={editing?.id ? t('editSite') : t('addSite')} onClose={() => setEditing(null)}
        footer={<><button className="btn" type="button" onClick={() => setEditing(null)}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="site-form" disabled={busy}>{busy ? t('saving') : t('save')}</button></>}>
        {editing && (
          <form id="site-form" onSubmit={save} className="form" noValidate>
            <FormErrors errors={errors} />
            <div className="field"><label htmlFor="s-name">{t('siteName')}</label><input id="s-name" className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} maxLength={60} required autoFocus autoComplete="off" /></div>
            <div className="field"><label htmlFor="s-order">{t('sitePosition')}</label><input id="s-order" className="input num" type="number" inputMode="numeric" min={0} max={9999} value={editing.order} onChange={(e) => setEditing({ ...editing, order: e.target.value })} aria-describedby="s-order-h" /><span className="hint" id="s-order-h">{t('sitePositionHint')}</span></div>
            <fieldset className="choice-list">
              <legend>{t('fSitePosition')}</legend>
              <div className="form-grid">
                <div className="field"><label htmlFor="s-lat">{t('fLat')}</label><input id="s-lat" className="input num" inputMode="decimal" value={editing.lat ?? ''} onChange={(e) => setEditing({ ...editing, lat: e.target.value })} autoComplete="off" /></div>
                <div className="field"><label htmlFor="s-lng">{t('fLng')}</label><input id="s-lng" className="input num" inputMode="decimal" value={editing.lng ?? ''} onChange={(e) => setEditing({ ...editing, lng: e.target.value })} autoComplete="off" /></div>
              </div>
            </fieldset>
            {editing.id && me.features.billing && <>
              <div className="field"><label htmlFor="s-bn">{t('siteBillingName')}</label><input id="s-bn" className="input" maxLength={120} value={editing.billingName ?? ''} placeholder={editing.name} onChange={(e) => setEditing({ ...editing, billingName: e.target.value })} aria-describedby="s-bn-h" /><span className="hint" id="s-bn-h">{t('siteBillingNameHint')}</span></div>
              <div className="field"><label htmlFor="s-ba">{t('siteBillingAddress')}</label><textarea id="s-ba" className="input" rows={3} maxLength={400} value={editing.billingAddress ?? ''} onChange={(e) => setEditing({ ...editing, billingAddress: e.target.value })} /></div>
            </>}
          </form>
        )}
      </Dialog>
      <Dialog open={Boolean(removing)} title={removing ? t('removeSiteTitle', { name: removing.name }) : ''} onClose={() => setRemoving(null)} role="alertdialog"
        footer={<><button className="btn" onClick={() => setRemoving(null)} autoFocus>{t('cancel')}</button><button className="btn btn-danger" onClick={() => void remove()} disabled={busy}>{t('remove')}</button></>}>
        <p>{t('removeSiteBody')}</p>
      </Dialog>
    </>
  );
}
