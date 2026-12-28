import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  compareVersions, DEVICE_TYPES, FIRMWARE_MAX_BYTES, formatDateTime, OPEN_STAGES, UPDATE_WAIT,
  type ApprovalDto, type Confirmation, type FirmwareDto, type FleetDevice, type UpdateCandidate, type UpdateDeviceDto, type UpdateJobDto, type UpdateStage,
} from '@kgp/shared';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { TypeName } from '../components/Picture.tsx';
import { useAllDevices } from '../lib/fleet.ts';
import { Icon } from '../components/Icon.tsx';
import { FormErrors } from '../components/Dialog.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useApprovalSent } from '../lib/approvals.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

export const stageText = (s: UpdateStage) => t(`stage_${s}` as StringKey);

const readFile = (f: File) => new Promise<string>((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(',')[1] ?? '');
  r.onerror = () => fail(r.error);
  r.readAsDataURL(f);
});

function Upload({ onDone }: { onDone: (list: FirmwareDto[], text: string) => void }) {
  const [typeKey, setType] = useState('');
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) { setErrors([t('fwFileMissing')]); return; }
    if (file.size > FIRMWARE_MAX_BYTES) { setErrors([t('fwFileTooBig', { n: FIRMWARE_MAX_BYTES / 1024 / 1024 })]); return; }
    setBusy(true); setErrors([]);
    try {
      const r = await api<{ firmware: FirmwareDto[] }>('POST', '/firmware', { typeKey, version, notes, fileName: file.name, data: await readFile(file) });
      onDone(r.firmware, t('fwUploaded', { v: version.trim() }));
      setVersion(''); setNotes(''); setFile(null); (e.target as HTMLFormElement).reset();
    } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('fwFileMissing')]); } finally { setBusy(false); }
  };
  return (
    <section className="panel" aria-labelledby="fw-up" style={{ marginTop: 16 }}>
      <div className="panel-head"><h2 id="fw-up">{t('fwUploadTitle')}</h2></div>
      <form className="panel-body form" style={{ maxWidth: 560 }} onSubmit={submit} noValidate>
        <FormErrors errors={errors} />
        <div className="field"><label htmlFor="fw-type">{t('colType')}</label>
          <select id="fw-type" className="select" value={typeKey} onChange={(e) => setType(e.target.value)}>
            <option value="">{t('fwChooseType')}</option>
            {Object.values(DEVICE_TYPES).sort((a, b) => a.label.localeCompare(b.label)).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
          </select></div>
        <div className="field"><label htmlFor="fw-ver">{t('fwVersion')}</label>
          <input id="fw-ver" className="input mono" value={version} maxLength={20} placeholder="1.0.2" autoComplete="off" onChange={(e) => setVersion(e.target.value)} aria-describedby="fw-ver-h" />
          <span className="hint" id="fw-ver-h">{t('fwVersionHint')}</span></div>
        <div className="field"><label htmlFor="fw-notes">{t('fwNotes')}</label>
          <textarea id="fw-notes" className="input" rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        <div className="field"><label htmlFor="fw-file">{t('fwFile')}</label>
          <input id="fw-file" className="input" type="file" accept=".bin,application/octet-stream" onChange={(e) => setFile(e.target.files?.[0] ?? null)} aria-describedby="fw-file-h" />
          <span className="hint" id="fw-file-h">{t('fwFileHint')}</span></div>
        <div><button className="btn btn-primary" disabled={busy}>{busy ? t('fwChecking') : t('fwUpload')}</button></div>
      </form>
    </section>
  );
}

const jobState = (j: UpdateJobDto) => {
  const open = OPEN_STAGES.reduce((n, s) => n + j.counts[s], 0);
  return open ? t('upRunning', { n: open }) : j.counts.held ? t('upHeld', { n: j.counts.held }) : t('upEnded');
};

const ver = (v: string | undefined) => (v ? (/^\d/.test(v) ? `v${v}` : v) : '—');

/** The state of a device's version in one label, as in the client's prototype. */
function VersionState({ d, uploaded }: { d: FleetDevice; uploaded: boolean }) {
  const i = d.info;
  if (i?.updateStage) return <b>{stageText(i.updateStage)}</b>;
  if (d.alert?.kind === 'update') return <>{d.alert.text}</>;
  if (i?.updateTo) return <span className="ver ver-old"><Icon name="upload" size={16} /> {t('odAvailable')}</span>;
  if (!i?.firmware) return <span className="muted">{t('odNotReported')}</span>;
  return uploaded ? <span className="ver ver-ok"><Icon name="tick" size={16} /> {t('infoUpdateNone')}</span> : <span className="muted">{t('odNoFile')}</span>;
}

/** Newest version to every device that has an older one. Each type has its own file, so it becomes one request for each type. */
function PushAll({ firmware, onClose, onSent }: { firmware: FirmwareDto[]; onClose: () => void; onSent: (text: string) => void }) {
  const [plan, setPlan] = useState<{ f: FirmwareDto; ids: string[] }[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [done] = useState(() => new Set<string>()); // after an error only the rest is sent again
  useEffect(() => {
    let alive = true;
    Promise.all(firmware.filter((f) => f.latest).map(async (f) => {
      const r = await api<{ devices: UpdateCandidate[] }>('GET', `/firmware/${f.id}/devices`);
      return { f, ids: r.devices.filter((d) => !d.busy && d.version && compareVersions(d.version, f.version) < 0).map((d) => d.id) };
    })).then((l) => { if (alive) setPlan(l.filter((x) => x.ids.length)); }, () => { if (alive) setFailed(true); });
    return () => { alive = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const n = plan?.reduce((s, x) => s + x.ids.length, 0) ?? 0;
  const send = async (confirm: Confirmation) => {
    if (!plan?.length) throw new ApiError(400, 'INPUT', t(failed ? 'loadFailed' : plan ? 'odEligibleNone' : 'loading'));
    let waiting = 0;
    for (const { f, ids } of plan) {
      if (done.has(f.id)) continue;
      const r = await api<{ approval?: ApprovalDto }>('POST', '/updates', { firmwareId: f.id, target: { deviceIds: ids }, waitMin: UPDATE_WAIT.start, confirm });
      done.add(f.id);
      if (r.approval) waiting++;
    }
    onSent(waiting ? t('odSentApproval', { n: waiting }) : t('odSent', { n }));
  };
  return (
    <ConfirmDialog open title={t('odPushAll')} action={t('odPushN', { n })} onClose={onClose} onConfirm={send}
      body={failed ? <div className="error-box" role="alert">{t('loadFailed')}</div> : !plan ? <Loading /> : <>
        <p style={{ margin: 0 }}>{t('odPushAllText')}</p>
        <ul className="push-list">{plan.map(({ f, ids }) => <li key={f.id}><TypeName type={f.typeKey} label={f.typeLabel} /> <b className="mono">{ver(f.version)}</b> <span className="muted">{t('odDevices', { n: ids.length })}</span></li>)}</ul>
        {plan.length === 0 && <div className="info-box">{t('odEligibleNone')}</div>}
      </>} />
  );
}

/** How far an update has got, from what the device reports. A queued one has not started; installing has no percentage. */
function Progress({ d }: { d: FleetDevice }) {
  const stage = d.info?.updateStage;
  if (!stage || stage === 'queued') return <>—</>;
  const done = stage === 'installing' ? undefined : d.info?.updateProgress ?? 0;
  return <><progress className="up-bar" max={100} {...(done === undefined ? {} : { value: done })} aria-label={t('upProgressFor', { name: d.name })} />{done !== undefined && <small className="num">{done} %</small>}</>;
}

/** The OTA page: updates that ran, the firmware library, and the upload form. */
function DeviceVersions({ firmware, onPushAll }: { firmware: FirmwareDto[]; onPushAll: () => void }) {
  const all = useAllDevices(true);
  const latest = new Map(firmware.filter((f) => f.latest).map((f) => [f.typeKey, f]));
  const rows = [...(all ?? [])]
    .sort((a, b) => Number(Boolean(b.device.info?.updateTo)) - Number(Boolean(a.device.info?.updateTo)) || a.device.name.localeCompare(b.device.name));
  const eligible = rows.filter((s) => s.device.info?.updateTo && !s.device.info.updateStage).length;
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(rows.length / 25));
  const at = Math.min(page, pages);
  return (
    <section className="panel" aria-labelledby="od-t">
      <div className="panel-head"><div><h2 id="od-t">{t('odTitle')}</h2><p>{t('odText')}</p></div>
        <div className="push-all"><button className="btn btn-primary" disabled={!eligible} onClick={onPushAll}><Icon name="upload" /> {t('odPushAll')}</button>
          {all && <span className="hint">{eligible ? t('odEligible', { n: eligible }) : t('odEligibleNone')}</span>}</div></div>
      {!all ? <Loading /> : rows.length === 0 ? <p className="panel-body muted">{t('odNone')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{t('odTitle')}</caption>
          <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('colType')}</th><th scope="col">{t('odNow')}</th><th scope="col">{t('infoLatest')}</th><th scope="col">{t('infoUpdate')}</th><th scope="col">{t('odProgress')}</th><th scope="col"><span className="sr-only">{t('colActions')}</span></th></tr></thead>
          <tbody>{rows.slice((at - 1) * 25, at * 25).map(({ device: d }) => {
            const f = latest.get(d.typeKey);
            return (
              <tr key={d.id}>
                <td className="primary-cell"><Link to={`/devices/${d.id}`}>{d.name}</Link></td>
                <td data-label={t('colType')}><TypeName type={d.typeKey} label={DEVICE_TYPES[d.typeKey]?.label ?? d.typeKey} /></td>
                <td data-label={t('odNow')} className="mono">{ver(d.info?.firmware)}</td>
                <td data-label={t('infoLatest')} className="mono">{ver(f?.version)}</td>
                <td data-label={t('infoUpdate')}><VersionState d={d} uploaded={Boolean(f)} /></td>
                <td data-label={t('odProgress')}><Progress d={d} /></td>
                <td>{f && d.info?.updateTo && !d.info.updateStage && <Link className="btn btn-primary" to={`/updates/new/${f.id}?device=${d.id}`} aria-label={t('odUpdateFor', { name: d.name, v: f.version })}>{t('odPush')}</Link>}{!(f && d.info?.updateTo && !d.info.updateStage) && <span aria-hidden="true">—</span>}</td>
              </tr>
            );
          })}</tbody>
        </table>
      )}
      {pages > 1 && <div className="pager"><button className="btn" disabled={at <= 1} onClick={() => setPage(at - 1)}>{t('prev')}</button><span className="num">{t('pageOf', { page: at, pages })}</span><button className="btn" disabled={at >= pages} onClick={() => setPage(at + 1)}>{t('next')}</button></div>}
    </section>
  );
}

export function Updates() {
  const fw = useLoad<{ firmware: FirmwareDto[] }>('/firmware');
  const jobs = useLoad<{ updates: UpdateJobDto[] }>('/updates');
  const [flash, setFlash] = useState('');
  const [error, setError] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const [pushAll, setPushAll] = useState(false);
  if (fw.error) return <LoadError error={fw.error} onRetry={fw.reload} />;
  if (!fw.data) return <Loading />;
  const list = fw.data.firmware;
  const remove = async (f: FirmwareDto) => {
    setError(''); setFlash('');
    try { fw.setData(await api('DELETE', `/firmware/${f.id}`)); setFlash(t('fwDeleted', { v: f.version })); } catch (e) { setError(e instanceof ApiError ? e.message : t('loadFailed')); } finally { setRemoving(null); }
  };
  return (
    <>
      <PageHead title={t('upTitle')} lede={t('upLede')} />
      <Flash text={flash} />
      {error && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{error}</div>}
      <DeviceVersions firmware={list} onPushAll={() => { setFlash(''); setPushAll(true); }} />
      {pushAll && <PushAll firmware={list} onClose={() => setPushAll(false)} onSent={(text) => { setPushAll(false); setFlash(text); jobs.reload(); window.scrollTo({ top: 0 }); }} />}
      <section className="panel" aria-labelledby="fw-lib" style={{ marginTop: 16 }}>
        <div className="panel-head"><h2 id="fw-lib">{t('fwLibrary')}</h2></div>
        {list.length === 0 ? <div className="empty"><h3>{t('fwNone')}</h3><p>{t('fwNoneText')}</p></div> : (
          <table className="ltable">
            <caption className="sr-only">{t('fwLibrary')}</caption>
            <thead><tr><th scope="col">{t('fwVersion')}</th><th scope="col">{t('colType')}</th><th scope="col">{t('fwNotes')}</th><th scope="col">{t('fwUploadedBy')}</th><th scope="col"><span className="sr-only">{t('colActions')}</span></th></tr></thead>
            <tbody>{list.map((f) => (
              <tr key={f.id}>
                <td className="primary-cell"><b className="mono">{f.version}</b>{f.latest && <> <span className="tag">{t('fwLatest')}</span></>}</td>
                <td data-label={t('colType')}><TypeName type={f.typeKey} label={f.typeLabel} /></td>
                <td data-label={t('fwNotes')} style={{ whiteSpace: 'pre-line' }}>{f.notes}</td>
                <td data-label={t('fwUploadedBy')}>{f.uploadedByName}, {formatDateTime(f.uploadedAt)}<small className="muted" style={{ display: 'block' }}>{Math.ceil(f.size / 1024)} KB · {f.chip}</small></td>
                <td><div className="toolbar">
                  <Link className="btn btn-primary" to={`/updates/new/${f.id}`} aria-label={t('upPushFor', { type: f.typeLabel, v: f.version })}>{t('upPush')}</Link>
                  {f.pushed ? <span className="hint">{t('fwKept')}</span> : removing === f.id
                    ? <button className="btn btn-danger" onClick={() => void remove(f)}>{t('fwDeleteSure')}</button>
                    : <button className="btn" aria-label={t('fwDeleteFor', { type: f.typeLabel, v: f.version })} onClick={() => setRemoving(f.id)}>{t('fwDelete')}</button>}
                </div></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
      <section className="panel" aria-labelledby="up-jobs" style={{ marginTop: 16 }}>
        <div className="panel-head"><h2 id="up-jobs">{t('upJobs')}</h2></div>
        {!jobs.data ? <Loading /> : jobs.data.updates.length === 0 ? <p className="panel-body">{t('upNoJobs')}</p> : (
          <table className="ltable">
            <caption className="sr-only">{t('upJobs')}</caption>
            <thead><tr><th scope="col">{t('colWhen')}</th><th scope="col">{t('repFirmwareCol')}</th><th scope="col">{t('upResult')}</th><th scope="col">{t('colReason')}</th></tr></thead>
            <tbody>{jobs.data.updates.map((j) => (
              <tr key={j.id}>
                <td className="primary-cell"><Link to={`/updates/${j.id}`}>{formatDateTime(j.createdAt)}</Link></td>
                <td data-label={t('repFirmwareCol')}>{j.typeLabel} <span className="mono">{j.version}</span></td>
                <td data-label={t('upResult')}><b>{jobState(j)}</b>, {t('upCounts', { ok: j.counts.updated, all: j.total, bad: j.counts.failed })}</td>
                <td data-label={t('colReason')}>{j.reason}<small className="muted" style={{ display: 'block' }}>{j.createdByName}</small></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
      <Upload onDone={(l, text) => { fw.setData({ firmware: l }); setError(''); setFlash(text); window.scrollTo({ top: 0 }); }} />
    </>
  );
}

/** Choosing the devices for one version (scope 2.2). */
export function PushUpdate() {
  const { id } = useParams();
  const go = useNavigate();
  const fw = useLoad<{ firmware: FirmwareDto[] }>('/firmware');
  const { data, error, reload } = useLoad<{ devices: UpdateCandidate[]; otherDevices: number }>(`/firmware/${id}/devices`);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [site, setSite] = useState('');
  const [testFirst, setTestFirst] = useState(false);
  const [test, setTest] = useState<Set<string>>(new Set());
  const [wait, setWait] = useState(String(UPDATE_WAIT.start));
  const [asking, setAsking] = useState(false);
  const sent = useApprovalSent();
  const [params] = useSearchParams();
  // Opened from one device's row, or from "update all older ones": those are already chosen.
  const from = params.get('device');
  const wantOlder = params.get('older') === '1';
  const version = fw.data?.firmware.find((x) => x.id === id)?.version;
  useEffect(() => {
    if (wantOlder && data && version) setChosen((c) => (c.size ? c : new Set(data.devices.filter((d) => !d.busy && d.version && compareVersions(d.version, version) < 0).map((d) => d.id))));
  }, [wantOlder, data, version]);
  useEffect(() => { if (from && data?.devices.some((d) => d.id === from && !d.busy)) setChosen((c) => (c.size ? c : new Set([from]))); }, [from, data]);
  if (error) return <LoadError error={error} onRetry={reload} />;
  const f = fw.data?.firmware.find((x) => x.id === id);
  if (!data || !f) return <Loading />;
  const sites = [...new Map(data.devices.map((d) => [d.siteId, d.siteName]))].sort((a, b) => a[1].localeCompare(b[1]));
  const shown = data.devices.filter((d) => !site || d.siteId === site);
  const free = shown.filter((d) => !d.busy);
  const older = free.filter((d) => d.version && compareVersions(d.version, f.version) < 0);
  const flip = (s: Set<string>, x: string) => { const n = new Set(s); if (n.has(x)) n.delete(x); else n.add(x); return n; };
  const offline = data.devices.filter((d) => chosen.has(d.id) && !d.online).length;
  const picked = data.devices.filter((d) => chosen.has(d.id));
  const push = async (confirm: Confirmation) => {
    const r = await api<{ approval?: ApprovalDto; update?: UpdateJobDto }>('POST', '/updates', {
      firmwareId: f.id, target: { deviceIds: [...chosen] }, ...(testFirst ? { testDeviceIds: [...test].filter((x) => chosen.has(x)) } : {}), waitMin: Number(wait) || 0, confirm,
    });
    setAsking(false);
    if (!sent(r) && r.update) go(`/updates/${r.update.id}`);
  };
  return (
    <>
      <PageHead title={t('upPushTitle', { v: f.version })} lede={f.typeLabel} actions={<Link className="btn" to="/updates">{t('upBack')}</Link>} />
      {data.devices.length === 0 ? <div className="panel empty"><h3>{t('upNoFit')}</h3><p>{t('upNoFitText')}</p></div> : (
        <section className="panel" aria-labelledby="up-choose">
          <div className="panel-head"><h2 id="up-choose">{t('upChoose')}</h2>{data.otherDevices > 0 && <p>{t('upOthers', { n: data.otherDevices })}</p>}</div>
          <div className="panel-body toolbar">
            <div className="field"><label htmlFor="up-site">{t('colSite')}</label>
              <select id="up-site" className="select" value={site} onChange={(e) => setSite(e.target.value)}><option value="">{t('upAllSites')}</option>{sites.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></div>
            <button className="btn" style={{ alignSelf: 'end' }} onClick={() => setChosen(new Set([...chosen, ...free.map((d) => d.id)]))}>{t('upChooseAll', { n: free.length })}</button>
            {older.length > 0 && <button className="btn" style={{ alignSelf: 'end' }} onClick={() => setChosen(new Set(older.map((d) => d.id)))}>{t('odAll', { n: older.length })}</button>}
            <button className="btn" style={{ alignSelf: 'end' }} disabled={!chosen.size} onClick={() => setChosen(new Set())}>{t('upChooseNone')}</button>
          </div>
          <ul className="pick-list">{shown.map((d) => (
            <li key={d.id}><label className="check"><input type="checkbox" checked={chosen.has(d.id)} disabled={d.busy} onChange={() => setChosen(flip(chosen, d.id))} />
              <span><b>{d.name}</b> <span className="muted">{d.siteName} · {d.version ? t('upNow', { v: d.version }) : t('upNowUnknown')}{d.version === f.version ? ` · ${t('upSame')}` : d.version && compareVersions(d.version, f.version) > 0 ? ` · ${t('upOlder')}` : ''}{d.busy ? ` · ${t('upBusy')}` : !d.online ? ` · ${t('upOffline')}` : ''}</span></span></label></li>
          ))}</ul>
          <div className="panel-body form" style={{ maxWidth: 620 }}>
            <label className="check"><input type="checkbox" checked={testFirst} disabled={chosen.size < 2} onChange={(e) => setTestFirst(e.target.checked)} /> {t('upTestFirst')}</label>
            {testFirst && <fieldset className="field"><legend>{t('upTestWhich')}</legend>
              {picked.map((d) => <label key={d.id} className="check"><input type="checkbox" checked={test.has(d.id)} onChange={() => setTest(flip(test, d.id))} /> {d.name}</label>)}</fieldset>}
            <div className="field"><label htmlFor="up-wait">{t('upWait')}</label>
              <input id="up-wait" className="input" type="number" min={UPDATE_WAIT.min} max={UPDATE_WAIT.max} style={{ width: 120 }} value={wait} onChange={(e) => setWait(e.target.value)} aria-describedby="up-wait-h" />
              <span className="hint" id="up-wait-h">{t('upWaitHint')}</span></div>
            {offline > 0 && <div className="warn-box">{t('upOfflineWarn', { n: offline })}</div>}
            <div><button className="btn btn-primary" disabled={!chosen.size || (testFirst && ![...test].some((x) => chosen.has(x)))} onClick={() => setAsking(true)}>{t('upPushN', { n: chosen.size })}</button></div>
          </div>
        </section>
      )}
      <ConfirmDialog open={asking} title={t('upPushTitle', { v: f.version })} action={t('upPush')} onClose={() => setAsking(false)} onConfirm={push}
        body={<p>{t('upConfirm', { type: f.typeLabel, v: f.version, n: chosen.size })} {testFirst ? t('upConfirmTest', { n: [...test].filter((x) => chosen.has(x)).length }) : ''}</p>} />
    </>
  );
}

function Row({ d, onRetry }: { d: UpdateDeviceDto; onRetry: () => void }) {
  const moving = OPEN_STAGES.includes(d.stage) && d.stage !== 'queued';
  return (
    <tr>
      <td className="primary-cell"><Link to={`/devices/${d.deviceId}`}>{d.deviceName}</Link>{d.test && <> <span className="tag">{t('upTestTag')}</span></>}<small className="muted" style={{ display: 'block' }}>{d.siteName}</small></td>
      <td data-label={t('upStage')}>
        <b className={d.stage === 'failed' ? 'txt-bad' : undefined}>{stageText(d.stage)}</b>{d.stage === 'downloading' && d.progress !== undefined ? ` ${d.progress} %` : ''}
        {moving && <progress className="up-bar" max={100} value={d.stage === 'installing' ? 100 : d.progress ?? 0} aria-label={t('upProgressFor', { name: d.deviceName })} />}
        {d.detail && <small style={{ display: 'block' }}>{d.detail}</small>}
      </td>
      <td data-label={t('upFrom')} className="mono">{d.fromVersion ?? '—'}</td>
      <td data-label={t('colWhen')}>{d.endedAt ? formatDateTime(d.endedAt) : moving && d.deadline ? t('upUntil', { time: formatDateTime(d.deadline) }) : '—'}</td>
      <td>{d.stage === 'failed' && <button className="btn" aria-label={t('upRetryFor', { name: d.deviceName })} onClick={onRetry}>{t('upRetry')}</button>}</td>
    </tr>
  );
}

/** One update with the stage of every device, refreshed while it runs (scope 2.3). */
export function UpdateDetail() {
  const { id } = useParams();
  const { data, error, reload, setData } = useLoad<{ update: UpdateJobDto }>(`/updates/${id}`);
  const [ask, setAsk] = useState<{ what: 'release' | 'retry' | 'cancel'; deviceIds?: string[] } | null>(null);
  const u = data?.update;
  const open = u ? OPEN_STAGES.some((s) => u.counts[s] > 0) : false;
  useEffect(() => {
    if (!open) return;
    const h = setInterval(reload, 2000);
    return () => clearInterval(h);
  }, [open, reload]);
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  if (!u?.devices) return <Loading />;
  const testOpen = u.devices.some((d) => d.test && OPEN_STAGES.includes(d.stage));
  const act = async (confirm: Confirmation) => {
    setData(await api<{ update: UpdateJobDto }>('POST', `/updates/${id}/${ask!.what}`, { ...(ask!.deviceIds ? { deviceIds: ask!.deviceIds } : {}), confirm }));
    setAsk(null);
  };
  return (
    <>
      <PageHead title={`${u.typeLabel} ${u.version}`} lede={t('upBy', { name: u.createdByName, time: formatDateTime(u.createdAt), reason: u.reason })} actions={<Link className="btn" to="/updates">{t('upBack')}</Link>} />
      <div className="panel panel-body" role="status" aria-live="polite" style={{ marginBottom: 16 }}><b>{jobState(u)}</b>, {t('upCounts', { ok: u.counts.updated, all: u.total, bad: u.counts.failed })}</div>
      {u.counts.held > 0 && <div className="panel panel-body" style={{ marginBottom: 16 }}>
        <p style={{ marginTop: 0 }}>{testOpen ? t('upHeldWait') : t('upHeldReady', { n: u.counts.held })}</p>
        <div className="toolbar"><button className="btn btn-primary" disabled={testOpen} onClick={() => setAsk({ what: 'release' })}>{t('upRelease', { n: u.counts.held })}</button>
          <button className="btn" onClick={() => setAsk({ what: 'cancel' })}>{t('upStop')}</button></div>
      </div>}
      <div className="panel">
        <table className="ltable">
          <caption className="sr-only">{t('upDevices')}</caption>
          <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('upStage')}</th><th scope="col">{t('upFrom')}</th><th scope="col">{t('colWhen')}</th><th scope="col"><span className="sr-only">{t('colActions')}</span></th></tr></thead>
          <tbody>{u.devices.map((d) => <Row key={d.deviceId} d={d} onRetry={() => setAsk({ what: 'retry', deviceIds: [d.deviceId] })} />)}</tbody>
        </table>
      </div>
      {u.counts.failed > 1 && <p><button className="btn" onClick={() => setAsk({ what: 'retry' })}>{t('upRetryAll', { n: u.counts.failed })}</button></p>}
      <ConfirmDialog open={ask !== null} title={ask ? t(`upAsk_${ask.what}` as StringKey) : ''} action={ask ? t(`upAskDo_${ask.what}` as StringKey) : ''} onClose={() => setAsk(null)} onConfirm={act} />
    </>
  );
}
