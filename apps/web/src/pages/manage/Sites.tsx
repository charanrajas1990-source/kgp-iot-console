import { useState, type FormEvent } from 'react';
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
        <section className="panel" style={{ marginTop: errors.length && !editing ? 16 : 0 }}>
          <table className="ltable">
            <caption className="sr-only">{t('sitesTitle')}</caption>
            <thead><tr><th scope="col" className="n">#</th><th scope="col">{t('siteName')}</th><th scope="col" className="n">{t('colDevices')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {data.sites.map((s) => (
                <tr key={s.id}>
                  <td className="n" data-label={t('sitePosition')}>{s.order}</td>
                  <td className="primary-cell"><b>{s.name}</b></td>
                  <td className="n" data-label={t('colDevices')}>{s.deviceCount}</td>
                  <td className="actions">
                    <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn" onClick={() => { setErrors([]); setEditing({ id: s.id, name: s.name, order: String(s.order), billingName: s.billingName ?? '', billingAddress: s.billingAddress ?? '', lat: s.lat === undefined ? '' : String(s.lat), lng: s.lng === undefined ? '' : String(s.lng) }); }} aria-label={`${t('edit')} ${s.name}`}>{t('edit')}</button>
                      {s.deviceCount === 0
                        ? <button className="btn btn-danger" onClick={() => { setErrors([]); setRemoving(s); }} aria-label={`${t('remove')} ${s.name}`}>{t('remove')}</button>
                        : <span className="hint muted" style={{ fontSize: 14.5, alignSelf: 'center' }}>{t('siteNotEmpty')}</span>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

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
