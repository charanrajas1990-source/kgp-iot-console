import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { can, DEVICE_TYPES, formatDateTime, readPlace, SLUG_PATTERN, slugFromName, telemetryTopic, type PhotoInput, type ApprovalDto, type DeviceAdmin, type DeviceInput, type SiteAdmin } from '@kgp/shared';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { Dialog, FormErrors } from '../../components/Dialog.tsx';
import { PhotoField } from '../../components/DevicePhoto.tsx';
import { Icon } from '../../components/Icon.tsx';
import { PlaceField } from '../../components/PlaceField.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { useApprovalSent } from '../../lib/approvals.ts';
import { useMe } from '../../lib/auth.tsx';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './common.tsx';

const TYPES = Object.values(DEVICE_TYPES).sort((a, b) => a.label.localeCompare(b.label));
/** The last choice in the list of sites. */
const NEW_SITE = '__new__';

type Form = { name: string; slug: string; typeKey: string; siteId: string; network: 'WiFi' | 'LTE'; vendor: string; interval: string; commandMode: 'legacy' | 'json'; reboot: boolean; ota: boolean; lat: string; lng: string; idle: string; liveFrom: string; liveTo: string };

export function DeviceForm() {
  const { id } = useParams();
  const editing = Boolean(id);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sitesQ = useLoad<{ sites: SiteAdmin[] }>('/manage/sites');
  const devQ = useLoad<{ device: DeviceAdmin }>(id ? `/manage/devices/${encodeURIComponent(id)}` : null);
  const fromDiscovered = params.get('slug');

  const [form, setForm] = useState<Form>(() => ({
    name: params.get('name') ?? '', slug: params.get('slug') ?? '', typeKey: params.get('type') ?? '', siteId: '',
    network: 'WiFi', vendor: '', interval: '60', commandMode: 'json', reboot: true, ota: true, lat: '', lng: '', idle: '', liveFrom: '', liveTo: '',
  }));
  const sent = useApprovalSent();
  const me = useMe();
  const [photo, setPhoto] = useState<PhotoInput | null | undefined>(undefined);
  const [newSite, setNewSite] = useState('');
  const [asking, setAsking] = useState<DeviceInput | null>(null);
  const [slugTouched, setSlugTouched] = useState(Boolean(params.get('slug')));
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const errRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const d = devQ.data?.device;
    if (!d) return;
    setForm({ name: d.name, slug: d.slug, typeKey: d.typeKey, siteId: d.siteId, network: d.network, vendor: d.vendor ?? '', interval: String(d.expectedIntervalSec), commandMode: d.commandMode, reboot: d.capabilities.reboot, ota: Boolean(d.capabilities.ota), lat: d.lat === undefined ? '' : String(d.lat), lng: d.lng === undefined ? '' : String(d.lng), idle: d.idleIntervalSec === undefined ? '' : String(d.idleIntervalSec), liveFrom: d.liveFrom ?? '', liveTo: d.liveTo ?? '' });
  }, [devQ.data]);
  useEffect(() => {
    const sites = sitesQ.data?.sites;
    if (!editing && sites?.length === 1 && !form.siteId) setForm((f) => ({ ...f, siteId: sites[0]!.id }));
  }, [sitesQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const slug = editing ? form.slug : slugTouched ? form.slug : slugFromName(form.name);
  const slugOk = SLUG_PATTERN.test(slug);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const typeDef = useMemo(() => DEVICE_TYPES[form.typeKey], [form.typeKey]);

  const mayAddSite = can(me, 'manageSettings') && me.siteIds === '*';
  const chosenSite = sitesQ.data?.sites.find((s) => s.id === form.siteId);
  const near = chosenSite?.lat !== undefined && chosenSite.lng !== undefined ? { lat: chosenSite.lat, lng: chosenSite.lng } : null;
  /** Saved at once, so that the device can be put in it. Its place on the map is the device's, if that is chosen already. */
  const addSite = async () => {
    if (!newSite.trim()) return;
    setBusy(true); setErrors([]);
    try {
      const at = readPlace(`${form.lat}, ${form.lng}`);
      const { site } = await api<{ site: SiteAdmin }>('POST', '/manage/sites', { name: newSite, position: at });
      sitesQ.setData((d) => ({ sites: [...(d?.sites ?? []), site] }));
      set('siteId', site.id); setNewSite('');
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
      setTimeout(() => errRef.current?.focus(), 0);
    } finally { setBusy(false); }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (form.siteId === NEW_SITE) { setErrors([t('fNewSiteFirst')]); setTimeout(() => errRef.current?.focus(), 0); return; }
    setBusy(true);
    setErrors([]);
    const body: DeviceInput = {
      name: form.name, slug, typeKey: form.typeKey, siteId: form.siteId, network: form.network,
      ...(form.vendor.trim() ? { vendor: form.vendor } : {}), expectedIntervalSec: Number(form.interval),
      commandMode: form.commandMode, capabilities: { reboot: form.reboot, ota: form.commandMode === 'json' && form.ota },
      ...(form.lat.trim() || form.lng.trim() ? { lat: Number(form.lat), lng: Number(form.lng) } : { lat: null, lng: null }),
      // A new device with nothing written here takes its type's speeds.
      ...(form.idle.trim() ? { idleIntervalSec: Number(form.idle), liveFrom: form.liveFrom || null, liveTo: form.liveTo || null } : editing ? { idleIntervalSec: null, liveFrom: null, liveTo: null } : {}),
    };
    try {
      if (editing) {
        await api('PUT', `/manage/devices/${id}`, body);
        if (photo !== undefined) await api('PUT', `/manage/devices/${id}/photo`, { photo });
        navigate('/manage/devices', { state: { flash: t('deviceSaved') } });
      } else {
        // Fields first; then the password and a reason (scope 1.2).
        await api('POST', '/manage/devices?check=1', body);
        setAsking(body);
      }
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
      setTimeout(() => errRef.current?.focus(), 0);
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    const d = devQ.data!.device;
    setBusy(true);
    try {
      const r = await api<{ device: DeviceAdmin }>('POST', `/manage/devices/${d.id}/${d.archivedAt ? 'restore' : 'archive'}`);
      devQ.setData(r);
      setConfirmArchive(false);
      navigate('/manage/devices', { state: { flash: r.device.archivedAt ? `${r.device.name}: ${t('statusArchived')}.` : `${r.device.name}: ${t('statusActive')}.` } });
    } catch (err) {
      setConfirmArchive(false);
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally {
      setBusy(false);
    }
  };

  const loadErr = sitesQ.error ?? devQ.error;
  if (loadErr) return <><Link to="/manage/devices" className="back"><Icon name="back" /> {t('devicesManageTitle')}</Link><LoadError error={loadErr} onRetry={() => { sitesQ.reload(); devQ.reload(); }} /></>;
  if (!sitesQ.data || (editing && !devQ.data)) return <Loading />;
  const device = devQ.data?.device;

  return (
    <>
      <Link to="/manage/devices" className="back"><Icon name="back" /> {t('devicesManageTitle')}</Link>
      <PageHead title={editing ? t('deviceEditTitle', { name: device!.name }) : t('deviceAddTitle')} />
      {fromDiscovered && !editing && <div className="info-box" style={{ marginBottom: 16 }}>{t('fromDiscovered', { topic: telemetryTopic(fromDiscovered) })}</div>}
      {device?.archivedAt && <div className="warn-box" style={{ marginBottom: 16 }}>{t('archivedNote', { time: formatDateTime(device.archivedAt) })}</div>}
      <section className="panel panel-body">
        <form className="form" onSubmit={submit} noValidate>
          <div ref={errRef} tabIndex={-1}><FormErrors errors={errors} /></div>
          <div className="form-grid">
            <div className="field span-2">
              <label htmlFor="d-name">{t('fName')}</label>
              <input id="d-name" className="input" value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={80} required aria-describedby="d-name-h" autoComplete="off" />
              <span className="hint" id="d-name-h">{t('fNameHint')}</span>
            </div>
            <div className="field span-2">
              <label htmlFor="d-slug">{t('fSlug')}</label>
              <input id="d-slug" className="input mono" value={slug} readOnly={editing} onChange={(e) => { setSlugTouched(true); set('slug', e.target.value.toLowerCase()); }} maxLength={64} aria-describedby="d-slug-h" aria-invalid={!editing && slug !== '' && !slugOk} autoComplete="off" spellCheck={false} />
              <span className="hint" id="d-slug-h">{editing ? t('fSlugFixed') : t('fSlugHint')} {slugOk && <>{t('fTopic')} <span className="mono">{telemetryTopic(slug)}</span></>}</span>
            </div>
            <div className="field">
              <label htmlFor="d-type">{t('fType')}</label>
              <select id="d-type" className="select" value={form.typeKey} onChange={(e) => set('typeKey', e.target.value)} required>
                <option value="">{t('fChooseType')}</option>
                {TYPES.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="d-site">{t('fSite')}</label>
              <select id="d-site" className="select" value={form.siteId} onChange={(e) => set('siteId', e.target.value)} required>
                <option value="">{t('fChooseSite')}</option>
                {sitesQ.data.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                {mayAddSite && <option value={NEW_SITE}>{t('fNewSite')}</option>}
              </select>
            </div>
            {form.siteId === NEW_SITE && (
              <div className="field span-2">
                <label htmlFor="d-newsite">{t('fNewSiteName')}</label>
                <div className="toolbar" style={{ flexWrap: 'nowrap' }}>
                  <input id="d-newsite" className="input" value={newSite} maxLength={60} autoFocus autoComplete="off" aria-describedby="d-newsite-h" onChange={(e) => setNewSite(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void addSite(); } }} />
                  <button type="button" className="btn btn-primary" onClick={() => void addSite()} disabled={busy || !newSite.trim()}>{t('fNewSiteSave')}</button>
                </div>
                <span className="hint" id="d-newsite-h">{t('fNewSiteHint')}</span>
              </div>
            )}
            {/* A new device waits for approval first; until then there is nothing to put a photo on. */}
            {me.approvals && !editing
              ? <div className="info-box span-2">{t('phAfterApproval')}</div>
              : <PhotoField d={device} value={photo} onChange={setPhoto} onBusy={setBusy} />}
            <PlaceField note={devQ.data?.device.gpsAt ? t('plHasGps') : undefined} lat={form.lat} lng={form.lng} near={near} onChange={(lat, lng) => setForm((f) => ({ ...f, lat, lng }))} />
            <fieldset className="choice-list">
              <legend>{t('fNetwork')}</legend>
              <div className="toolbar">
                {(['WiFi', 'LTE'] as const).map((n) => (
                  <label key={n} className="choice" style={{ flex: 1 }}>
                    <input type="radio" name="network" checked={form.network === n} onChange={() => set('network', n)} />
                    <b>{n === 'WiFi' ? t('annWifi') : t('annLte')}</b>
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor="d-int">{t('fInterval')}</label>
              <input id="d-int" className="input num" type="number" inputMode="numeric" min={5} max={86400} step={1} value={form.interval} onChange={(e) => set('interval', e.target.value)} aria-describedby="d-int-h" />
              <span className="hint" id="d-int-h">{t('fIntervalHint')}</span>
            </div>
            <div className="field">
              <label htmlFor="d-idle">{t('fIdle')}</label>
              <input id="d-idle" className="input num" type="number" inputMode="numeric" min={5} max={86400} step={1} value={form.idle} onChange={(e) => set('idle', e.target.value)} aria-describedby="d-idle-h" />
              <span className="hint" id="d-idle-h">{t('fIdleHint')}</span>
            </div>
            {form.idle.trim() !== '' && (
              <div className="toolbar">
                <div className="field"><label htmlFor="d-lf">{t('fLiveFrom')}</label><input id="d-lf" className="input" type="time" value={form.liveFrom} onChange={(e) => set('liveFrom', e.target.value)} /></div>
                <div className="field"><label htmlFor="d-lt">{t('fLiveTo')}</label><input id="d-lt" className="input" type="time" value={form.liveTo} onChange={(e) => set('liveTo', e.target.value)} /></div>
              </div>
            )}
            <div className="field span-2">
              <label htmlFor="d-vendor">{t('fVendor')}</label>
              <input id="d-vendor" className="input" value={form.vendor} onChange={(e) => set('vendor', e.target.value)} maxLength={60} autoComplete="off" />
            </div>
            {(!typeDef || typeDef.controllable) && (
              <fieldset className="choice-list span-2">
                <legend>{t('fCommandMode')}</legend>
                <label className="choice">
                  <input type="radio" name="cmd" checked={form.commandMode === 'legacy'} onChange={() => set('commandMode', 'legacy')} />
                  <b>{t('cmdLegacy')}</b><small>{t('fLegacyHint')}</small>
                </label>
                <label className="choice">
                  <input type="radio" name="cmd" checked={form.commandMode === 'json'} onChange={() => set('commandMode', 'json')} />
                  <b>{t('cmdJson')}</b><small>{t('fJsonHint').replace('{id}', slugOk ? slug : '{id}')}</small>
                </label>
                <label className="choice">
                  <input type="checkbox" checked={form.reboot} onChange={(e) => set('reboot', e.target.checked)} />
                  <b>{t('fReboot')}</b><small>{t('fRebootHint')}</small>
                </label>
              </fieldset>
            )}
            {form.commandMode === 'json' && (
              <label className="choice span-2">
                <input type="checkbox" checked={form.ota} onChange={(e) => set('ota', e.target.checked)} />
                <b>{t('fOta')}</b><small>{t('fOtaHint')}</small>
              </label>
            )}
          </div>
          <div className="form-actions">
            <button className="btn btn-primary" type="submit" disabled={busy}>{busy ? t('saving') : editing ? t('save') : t('addDevice')}</button>
            <Link className="btn btn-quiet" to="/manage/devices">{t('cancel')}</Link>
            {device && (
              <button type="button" className={`btn ${device.archivedAt ? '' : 'btn-danger'}`} style={{ marginLeft: 'auto' }} onClick={() => (device.archivedAt ? void toggleArchive() : setConfirmArchive(true))} disabled={busy}>
                {device.archivedAt ? t('restoreDevice') : t('archiveDevice')}
              </button>
            )}
          </div>
        </form>
      </section>
      <ConfirmDialog open={Boolean(asking)} title={t('addConfirmTitle', { name: asking?.name ?? '' })} action={t('addDevice')}
        body={<p style={{ margin: 0 }}>{t('addConfirmBody', { topic: telemetryTopic(asking?.slug ?? '') })}</p>}
        onClose={() => setAsking(null)}
        onConfirm={async (confirm) => {
          const r = await api<{ device: DeviceAdmin; approval?: ApprovalDto }>('POST', '/manage/devices', { ...asking, confirm });
          if (sent(r)) return;
          // The device is there already: a photo that fails can be added on its page.
          if (photo) await api('PUT', `/manage/devices/${r.device.id}/photo`, { photo }).catch(() => undefined);
          // Its own page shows the starter code and the steps to connect it (scope 1.3).
          navigate(`/devices/${r.device.id}#connect`, { state: { flash: t('deviceAddedName', { name: r.device.name }) } });
        }} />
      {device && (
        <Dialog open={confirmArchive} title={t('archiveTitle', { name: device.name })} onClose={() => setConfirmArchive(false)} role="alertdialog"
          footer={<><button className="btn" onClick={() => setConfirmArchive(false)} autoFocus>{t('cancel')}</button><button className="btn btn-danger" onClick={() => void toggleArchive()} disabled={busy}>{t('archiveDevice')}</button></>}>
          <p>{t('archiveBody')}</p>
        </Dialog>
      )}
    </>
  );
}
