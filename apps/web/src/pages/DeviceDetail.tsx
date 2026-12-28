import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { can, DEVICE_PASSWORD_MAX, DEVICE_PASSWORD_MIN, devicePasswordProblem, distanceText, formatAgo, formatDateTime, formatTime, mapsLink, metresBetween, periodText, secondsText, type ScheduleListDto, type Confirmation, type FleetDevice, type ReadingsResponse } from '@kgp/shared';
import { HistoryChart } from '../components/HistoryChart.tsx';
import { Icon } from '../components/Icon.tsx';
import { Instrument } from '../components/instruments/Instruments.tsx';
import { ownSchedule, saveTimes, startTimes, TimesFields, type Times } from '../components/AutoTimes.tsx';
import { todayIst } from '../components/ScheduleFields.tsx';
import { useLoad } from '../lib/useLoad.ts';
import { CodeDialog } from '../components/CodeDialog.tsx';
import { DevicePhoto } from '../components/DevicePhoto.tsx';
import { TypePicture } from '../components/Picture.tsx';
import { activity, splitSchedule } from '../lib/activity.ts';
import { ReadingTiles } from '../components/ReadingTiles.tsx';
import { StateTag } from '../components/StateTag.tsx';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { ControlPanel } from '../components/ControlPanel.tsx';
import { DeviceAlerts } from '../components/DeviceAlerts.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { api, ApiError, download } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { formatValue, modeWord, rangeText, shown } from '../lib/device.ts';
import { useLive, useNow } from '../lib/live.ts';
import { useOffline } from '../lib/offline.ts';
import { t, type StringKey } from '../lib/strings.ts';

const PlaceMap = lazy(() => import('../components/PlaceMap.tsx'));

type RangeKey = '1h' | '24h' | '7d' | '30d' | 'custom';
const SPANS: Record<Exclude<RangeKey, 'custom'>, number> = { '1h': 3600_000, '24h': 24 * 3600_000, '7d': 7 * 86400_000, '30d': 30 * 86400_000 };

/** yyyy-mm-ddThh:mm in IST, for datetime-local inputs. */
const toIstInput = (d: Date) => new Date(d.getTime() + 330 * 60_000).toISOString().slice(0, 16);
const fromIstInput = (s: string) => new Date(Date.parse(`${s}:00Z`) - 330 * 60_000);

type Tab = 'details' | 'visual' | 'logs';
const TABS: { key: Tab; icon: string; label: StringKey }[] = [{ key: 'details', icon: 'screen', label: 'tabDetails' }, { key: 'visual', icon: 'chart', label: 'tabVisual' }, { key: 'logs', icon: 'terminal', label: 'tabLogs' }];

export function DeviceDetail() {
  const { id = '' } = useParams();
  const live = useLive();
  const me = useMe();
  const now = useNow(1000);
  const flash = (useLocation().state as { flash?: string } | null)?.flash;
  const [device, setDevice] = useState<FleetDevice | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [again, setAgain] = useState(0);
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x.key === params.get('tab'))?.key ?? 'details';
  const openTab = (k: Tab) => setParams((o) => { const n = new URLSearchParams(o); if (k === 'details') n.delete('tab'); else n.set('tab', k); return n; }, { replace: true });

  useEffect(() => {
    let alive = true;
    const load = () => api<{ device: FleetDevice }>('GET', `/devices/${encodeURIComponent(id)}`)
      .then((r) => { if (alive) { setDevice(r.device); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? { status: e.status, message: e.message } : { status: 0, message: t('loadFailed') }); });
    void load();
    const iv = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(iv); };
  }, [id, again]);

  if (error && !device) {
    return (
      <>
        <Link to="/" className="back"><Icon name="back" /> {t('backToFleet')}</Link>
        <div className="panel empty" role="alert">
          <h3>{error.status === 404 ? t('notFound') : t('loadFailed')}</h3>
          <p>{error.status === 404 ? t('notFoundHint') : error.status === 0 ? t('offlineNoCopy') : error.message}</p>
        </div>
      </>
    );
  }
  if (!device) {
    return <div aria-busy="true"><div className="skeleton" style={{ width: 280, height: 28, margin: '12px 0' }} /><div className="skeleton" style={{ height: 320 }} /></div>;
  }

  const s = shown(device, live.entries.get(device.id), now);
  const type = s.type;
  if (!type) return <div className="panel empty">Unknown device type “{device.typeKey}”.</div>;
  const primary = type.metrics.find((m) => m.key === type.primary)!;
  const watched = type.limit && type.limit.metric !== type.primary ? type.metrics.find((m) => m.key === type.limit!.metric) : undefined;

  return (
    <>
      <div className="page-head dev-head">
        <Link to="/" className="btn btn-quiet icon-btn dev-back" aria-label={t('backToFleet')} title={t('backToFleet')}><Icon name="back" size={22} /></Link>
        <div className="dev-id">
          <h1>{device.name}</h1>
          <p>{device.siteName}</p>
        </div>
        <DeviceActions id={device.id} slug={device.slug} vendor={device.vendor} photo={Boolean(device.photoAt)} />
      </div>
      <div className="dev-tabs no-print">
        <div role="tablist" aria-label={t('tabsLabel')} onKeyDown={(e) => {
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          const next = TABS[(TABS.findIndex((x) => x.key === tab) + step + TABS.length) % TABS.length]!.key;
          openTab(next); document.getElementById(`tab-${next}`)?.focus();
        }}>
          {TABS.map((x) => <button key={x.key} type="button" role="tab" id={`tab-${x.key}`} aria-selected={tab === x.key} aria-controls="tab-panel" tabIndex={tab === x.key ? 0 : -1} onClick={() => openTab(x.key)}><Icon name={x.icon} size={20} /> {t(x.label)}</button>)}
        </div>
      </div>

      {s.conn === 'offline' && s.lastSeenAt && <div className="warn-box" role="status" style={{ marginBottom: 16 }}>{t('offlineBanner', { ago: formatAgo(s.lastSeenAt, now).replace(' ago', ''), time: formatDateTime(s.lastSeenAt) })}</div>}
      {flash && s.conn === 'never' && <div className="ok-box" role="status" style={{ marginBottom: 16 }}>{flash}</div>}
      {s.conn === 'never' && !mayGetStarter(me, device.vendor) && <div className="info-box" role="status" style={{ marginBottom: 16 }}>{t('neverBanner')}</div>}
      {device.alert && <div className="warn-box" role="status" style={{ marginBottom: 16 }}>{device.alert.text} <Link to={`/alerts/${device.alert.id}`}>{t('adOpen')}</Link></div>}
      {type.lifeSafety && <div className="notice-safety" style={{ marginBottom: 16 }}>{t('lifeSafety')}</div>}

      <div role="tabpanel" id="tab-panel" aria-labelledby={`tab-${tab}`}>
        {tab === 'details' && <>
          <div className="dev-grid">
            <div className="panel dev-main">
              <Hero s={s} now={now} />
              <Timing device={device} controllable={type.controllable} online={s.conn === 'online'} onChanged={() => setAgain((n) => n + 1)} />
            </div>
            <section className="panel" aria-labelledby="readings-title">
              <div className="panel-head"><h2 id="readings-title">{t('readingsTitle')}</h2><p>{t('readingsSub')}</p></div>
              <ReadingTiles s={s} />
              {!type.controllable && <div className="panel-body muted" style={{ borderTop: '1px solid var(--line)', fontSize: 14.5 }}>{t('monitoringOnly')}</div>}
            </section>
          </div>
          {me.features.control && <ControlPanel deviceId={device.id} deviceName={device.name} typeLabel={type.label} conn={s.conn} mode={device.mode} device={device} />}
          <Whereabouts d={device} now={now} online={s.conn === 'online'} />
          {me.features.ota && <FirmwareCard d={device} />}
          {me.features.alerts && <DeviceAlerts deviceId={device.id} siteId={device.siteId} />}
          <DeviceInfo device={device} typeLabel={type.label} />
          {s.conn === 'never' && mayGetStarter(me, device.vendor) && <ConnectGuide key={device.id} id={device.id} slug={device.slug} network={device.network} />}
        </>}
        {tab === 'visual' && <>
          <section className="panel instrument-panel" aria-label={primary.label}>
            <InstrumentWithTrend deviceId={device.id} metricKey={primary.key} s={s} />
            {watched && <InstrumentWithTrend deviceId={device.id} metricKey={watched.key} s={s} />}
          </section>
          <History deviceId={device.id} typeKey={device.typeKey} limit={device.limit} now={now} />
        </>}
        {tab === 'logs' && <DeviceMessages deviceId={device.id} />}
      </div>
    </>
  );
}

/** The device in the middle of the page: its picture, whether it is working, its connection and signal. */
function Hero({ s, now }: { s: ReturnType<typeof shown>; now: Date }) {
  const { offline } = useOffline();
  const { device } = s;
  const type = s.type!;
  // Working or not comes from what the device measures. When it is silent nobody knows, so its state is shown instead.
  const act = s.conn === 'online' && !offline ? activity(type, s.values) : null;
  const drawn = type.instrument !== 'value' && !device.photoAt;
  const signal = device.info?.signal;
  return (
    <div className={`hero${act === 'on' ? ' is-on' : ''}`}>
      {device.photoAt ? <DevicePhoto d={device} /> : drawn ? <InstrumentWithTrend deviceId={device.id} metricKey={type.primary} s={s} /> : <span className="hero-ring"><TypePicture type={device.typeKey} size={136} /></span>}
      {act && <p className="hero-word"><b>{t(act === 'on' ? 'devActive' : 'devInactive')}</b> <span className={`onoff is-${act}`}>{t(act === 'on' ? 'isOn' : 'isOff')}</span></p>}
      <p className="hero-type">{type.label}{type.controllable && <> · {t('colMode')}: <b>{modeWord(device.mode)}</b></>}{device.simulated && <> <span className="tag tag-sim">{t('simulated')}</span></>}</p>
      <div className="dev-status" aria-live="polite">
        <StateTag s={s} />
        <span className="seen num">{s.lastSeenAt ? <>{t('lastSeen', { ago: formatAgo(s.lastSeenAt, now) })} <span className="hide-sm">{t('lastSeenAt', { time: formatTime(s.lastSeenAt) })}</span></> : t('stNever')}</span>
      </div>
      {signal !== undefined && <p className="hero-signal num"><Icon name={device.network === 'WiFi' ? 'wifi' : 'lte'} /> {t('devSignal')}: {signal} dBm <span className="tag">{signalWord(signal)}</span></p>}
    </div>
  );
}

/** What the device said about itself, exactly as it arrived. */
function DeviceMessages({ deviceId }: { deviceId: string }) {
  const [list, setList] = useState<{ at: string; body: string }[] | null>(null);
  useEffect(() => {
    let alive = true;
    setList(null);
    api<{ messages: { at: string; body: string }[] }>('GET', `/devices/${deviceId}/messages`).then((r) => { if (alive) setList(r.messages); }).catch(() => { if (alive) setList([]); });
    return () => { alive = false; };
  }, [deviceId]);
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="devmsg-title">
      <div className="panel-head"><h2 id="devmsg-title">{t('devMsgTitle')}</h2><p>{t('devMsgSub')}</p></div>
      {!list ? <p className="panel-body" aria-busy="true">…</p> : !list.length ? <p className="panel-body muted">{t('devMsgNone')}</p> : <ul className="devmsg" tabIndex={0} aria-labelledby="devmsg-title">
        {list.map((m, i) => <li key={`${m.at}${i}`}><time dateTime={m.at}>{formatDateTime(m.at)}</time><code>{m.body}</code></li>)}
      </ul>}
    </section>
  );
}

/** The schedule it follows, Live view, and a reboot at a chosen time (scope 1.7–1.9). */
function Timing({ device, controllable, online, onChanged }: { device: FleetDevice; controllable: boolean; online: boolean; onChanged: () => void }) {
  const me = useMe();
  const { offline } = useOffline();
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [at, setAt] = useState('');
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const list = useLoad<ScheduleListDto>(me.features.schedules && controllable ? '/schedules' : null);
  const own = ownSchedule(list.data, device.id);
  const [times, setTimes] = useState<Times | null>(null);
  const [removing, setRemoving] = useState(false);
  const acts = can(me, 'control') && !offline;
  if (!me.features.schedules || (!controllable && !acts)) return null;
  const clock = splitSchedule(device.scheduleText);
  const liveView = async () => {
    setBusy(true); setErr(''); setMsg('');
    try { await api('POST', `/devices/${device.id}/live-view`, { minutes: 5 }); setMsg(t('liveViewAsked')); } catch (e) { setErr(e instanceof ApiError ? e.message : t('loadFailed')); } finally { setBusy(false); }
  };
  return (
    <section className="dev-times" aria-labelledby="timing-title">
      <div className="panel-head"><h2 id="timing-title"><Icon name="clock" size={21} /> {t('devSchedTitle')}</h2><Link className="btn" to="/schedules">{t('devSchedAll')}</Link></div>
      <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
        {controllable && clock && (
          <div className="times-box">
            <div><Icon name="moon" size={21} /><span>{t('timeOn')}</span><b className="num">{clock.on}</b></div>
            <div><Icon name="arrow" size={19} /><b className="num times-long">{t('timeHours', { n: clock.hours })}</b></div>
            <div><Icon name="sun" size={21} /><span>{t('timeOff')}</span><b className="num">{clock.off}</b></div>
          </div>
        )}
        {controllable && <p>{device.scheduleText ? t('devSchedFollows', { text: device.scheduleText }) : t('devSchedNone')}{device.scheduleText && device.mode !== 'auto' && <> {t('devSchedManual')}</>}</p>}
        {own && !own.enabled && <p className="muted">{t('atOwnOff')}</p>}
        {own?.enabled && own.from && own.from > todayIst() && <p>{t('atComing', { text: `${own.todayText}, ${periodText(own)}` })}</p>}
        {controllable && list.data?.mayEdit && !offline && (
          <div className="toolbar">
            <button className="btn btn-primary" type="button" onClick={() => setTimes(startTimes(own))}><Icon name="clock" /> {t(own ? 'atChange' : 'atSetBtn')}</button>
            {own && <button className="btn" type="button" onClick={() => setRemoving(true)}>{t('atRemove')}</button>}
          </div>
        )}
        {device.liveViewUntil && Date.parse(device.liveViewUntil) > Date.now() && <p className="info-box">{t('liveViewOn', { time: formatTime(device.liveViewUntil) })}</p>}
        {acts && (
          <div className="toolbar">
            <button className="btn" type="button" disabled={busy || !online} onClick={() => void liveView()}>{t('liveViewBtn')}</button>
            <button className="btn" type="button" onClick={() => setPicking(!picking)} aria-expanded={picking}>{t('rebootScheduleGroup')}</button>
          </div>
        )}
        {picking && (
          <form className="toolbar" onSubmit={(e) => { e.preventDefault(); if (at) setAsking(true); }}>
            <div className="field"><label htmlFor="dt-at">{t('rebootAt')}</label><input id="dt-at" className="input" type="datetime-local" required value={at} onChange={(e) => setAt(e.target.value)} /></div>
            <button className="btn btn-primary" type="submit" style={{ alignSelf: 'end' }}>{t('rebootScheduleBtn')}</button>
          </form>
        )}
        <div role="status">{msg}</div>
        {err && <p className="error-box" role="alert">{err}</p>}
      </div>
      <ConfirmDialog open={times !== null} title={t('atTitle', { name: device.name })} action={t('atSave')} onClose={() => setTimes(null)}
        body={times && <TimesFields id="ot" value={times} onChange={setTimes} d={device} applies={false} />}
        onConfirm={async (confirm: Confirmation) => { await saveTimes(device, own, times!, confirm); setTimes(null); list.reload(); onChanged(); setMsg(t(device.mode === 'auto' || !device.mode ? 'atSaved' : 'atSavedManual')); }} />
      <ConfirmDialog open={removing} danger title={t('atRemove')} action={t('atRemove')} body={<p>{t('atRemoveBody')}</p>} onClose={() => setRemoving(false)}
        onConfirm={async (confirm: Confirmation) => { await api('POST', `/schedules/${own!.id}/delete`, { confirm }); setRemoving(false); list.reload(); onChanged(); setMsg(t('atRemoved')); }} />
      <ConfirmDialog open={asking} title={`${t('rebootScheduleBtn')}: ${device.name}`} action={t('rebootScheduleBtn')} body={<p>{formatDateTime(fromIstInput(at || '2026-01-01T00:00'))}</p>}
        onClose={() => setAsking(false)}
        onConfirm={async (confirm: Confirmation) => {
          await api('POST', '/reboots/scheduled', { deviceId: device.id, at: fromIstInput(at).toISOString(), confirm });
          setAsking(false); setPicking(false); setMsg(t('rebootScheduledOk'));
        }} />
    </section>
  );
}

/** Where the device stands, on a map: from its own GPS, or as chosen by an Admin. */
function Whereabouts({ d, now, online }: { d: FleetDevice; now: Date; online: boolean }) {
  const me = useMe();
  const edit = me.features.deviceManagement && can(me, 'manageDevices');
  const exact = d.lat !== undefined && d.lng !== undefined && (d.place === 'gps' || d.place === 'chosen') ? { lat: d.lat, lng: d.lng } : null;
  const away = exact && d.chosen ? metresBetween(exact, d.chosen) : 0;
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="where-title">
      <div className="panel-head"><h2 id="where-title">{t('whTitle')}</h2>
        {exact && <p>{d.place === 'gps' ? t(online ? 'whGps' : 'whGpsLast', { ago: formatAgo(d.gpsAt!, now) }) : t('whChosen')}</p>}</div>
      <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
        {exact ? (
          <>
            <Suspense fallback={<div className="map-box place-map" aria-busy="true" />}><PlaceMap place={exact} /></Suspense>
            <div className="toolbar">
              <span className="num"><b>{`${exact.lat.toFixed(6)}, ${exact.lng.toFixed(6)}`}</b> · {d.siteName}</span>
              <a className="btn" href={mapsLink(exact)} target="_blank" rel="noreferrer"><Icon name="map" /> {t('whOpen')}</a>
              {edit && d.place === 'chosen' && <Link className="btn btn-quiet" to={`/manage/devices/${d.id}/edit`}>{t('whChange')}</Link>}
            </div>
            {away > 100 && <p className="info-box">{t('whAway', { m: distanceText(away) })}</p>}
          </>
        ) : (
          <>
            <p>{t('whNone', { site: d.siteName })}{edit ? '' : ` ${t('whAsk')}`}</p>
            {edit && <div><Link className="btn btn-primary" to={`/manage/devices/${d.id}/edit`}><Icon name="pin" /> {t('whSet')}</Link></div>}
          </>
        )}
      </div>
    </section>
  );
}

/** Scope 1.5, "Device information": ID, type, vendor, SIM operator and signal, firmware, date added. */
function DeviceInfo({ device, typeLabel }: { device: FleetDevice; typeLabel: string }) {
  const i = device.info;
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="info-title">
      <div className="panel-head"><h2 id="info-title">{t('infoTitle')}</h2><p>{t('infoSub')}</p></div>
      <div className="panel-body">
        <dl className="facts">
          <dt>{t('fSlug')}</dt><dd className="mono">{device.slug}</dd>
          <dt>{t('fType')}</dt><dd>{typeLabel}</dd>
          <dt>{t('fVendor')}</dt><dd>{device.vendor ?? '—'}</dd>
          <dt>{t('fNetwork')}</dt><dd>{device.network === 'WiFi' ? t('annWifi') : t('annLte')}</dd>
          {device.network === 'LTE' && <><dt>{t('infoSim')}</dt><dd>{i?.simOperator ?? t('infoNotSent')}</dd></>}
          <dt>{t('infoSignal')}</dt><dd className="num">{i?.signal !== undefined ? `${i.signal} dBm (${signalWord(i.signal)})` : t('infoNotSent')}</dd>
          <dt>{t('colFirmware')}</dt><dd className="mono">{i?.firmware ?? t('infoNotSent')}{i?.updateTo && <> <span className="tag">{t('upAvailable', { v: i.updateTo })}</span></>}</dd>
          <dt>{t('infoSpeed')}</dt><dd className="num">{device.plan ? `${secondsText(device.plan.liveSec)}${device.plan.liveFrom ? ` (${t('ivWindow', { from: device.plan.liveFrom, to: device.plan.liveTo ?? '' })}), ${secondsText(device.plan.idleSec)}` : ''}` : secondsText(device.expectedIntervalSec)}</dd>
          <dt>{t('infoAdded')}</dt><dd>{device.createdAt ? formatDateTime(device.createdAt) : '—'}</dd>
        </dl>
      </div>
    </section>
  );
}

const signalWord = (dbm: number) => (dbm >= -70 ? t('signalGood') : dbm >= -85 ? t('signalFair') : t('signalWeak'));

/** The password the device signs in to the broker with. Made here, shown once, never stored as text. */
function ConnectionPassword({ id, slug }: { id: string; slug: string }) {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState<{ madeAt: string; madeByName: string } | null>();
  const [made, setMade] = useState<{ userName: string; password: string }>();
  const [copied, setCopied] = useState(false);
  const [own, setOwn] = useState<string>(); // typed by the Admin; undefined: the console makes one
  const [show, setShow] = useState(false);
  const start = () => {
    setInfo(undefined); setOwn(undefined); setShow(false); setCopied(false); setOpen(true);
    api<{ password: { madeAt: string; madeByName: string } | null }>('GET', `/manage/devices/${id}/connection`).then((r) => setInfo(r.password)).catch(() => undefined);
  };
  return (
    <>
      <button className="btn btn-quiet" onClick={start}><Icon name="shield" /> {t('connPassword')}</button>
      <ConfirmDialog open={open} title={t('connPassword')} action={t(info ? 'connMakeNew' : own === undefined ? 'connMake' : 'connUse')} danger={Boolean(info)} onClose={() => { setOpen(false); setOwn(undefined); }}
        body={<>
          <p style={{ margin: 0 }}>{t('connBody')}</p>
          {info && <div className="info-box">{t('connExisting', { when: formatDateTime(info.madeAt), who: info.madeByName })} {t('connBoard')}</div>}
          <fieldset className="field" style={{ border: 0, margin: 0, padding: 0 }}>
            <legend>{t('connWhich')}</legend>
            <label className="check"><input type="radio" name="conn-which" checked={own === undefined} onChange={() => setOwn(undefined)} /> {t('connAuto')}</label>
            <label className="check"><input type="radio" name="conn-which" checked={own !== undefined} onChange={() => setOwn('')} /> {t('connOwn')}</label>
          </fieldset>
          {own !== undefined && <div className="field">
            <label htmlFor="conn-own">{t('connOwnLabel')}</label>
            <div className="pw-wrap">
              <input id="conn-own" className="input mono" type={show ? 'text' : 'password'} autoComplete="new-password" autoCapitalize="none" spellCheck={false} maxLength={DEVICE_PASSWORD_MAX} value={own} onChange={(e) => setOwn(e.target.value)} aria-describedby="conn-own-h" />
              <button type="button" className="pw-toggle" onClick={() => setShow(!show)} aria-pressed={show} aria-controls="conn-own">{show ? t('hidePassword') : t('showPassword')}</button>
            </div>
            <span className="hint" id="conn-own-h">{t('connOwnHint', { min: DEVICE_PASSWORD_MIN, max: DEVICE_PASSWORD_MAX })}</span>
          </div>}
        </>}
        onConfirm={async (c) => {
          const problem = own === undefined ? null : devicePasswordProblem(own, slug);
          if (problem) throw new ApiError(400, 'INPUT', problem);
          setMade(await api<{ userName: string; password: string }>('POST', `/manage/devices/${id}/connection`, { ...c, ...(own === undefined ? {} : { devicePassword: own }) }));
          setOpen(false); setOwn(undefined);
        }} />
      <Dialog open={Boolean(made)} title={t('connMadeTitle')} onClose={() => setMade(undefined)}
        footer={<><button className="btn" onClick={() => { void navigator.clipboard.writeText(made!.password).then(() => setCopied(true), () => undefined); }}>{copied ? t('connCopied') : t('connCopy')}</button><button className="btn btn-primary" onClick={() => setMade(undefined)}>{t('connDone')}</button></>}>
        <p style={{ margin: 0 }}>{t('connMadeBody')}</p>
        <dl className="kv"><div><dt>{t('connUser')}</dt><dd className="mono">{made?.userName}</dd></div><div><dt>{t('connPassword')}</dt><dd className="mono">{made?.password}</dd></div></dl>
      </Dialog>
    </>
  );
}

/** Version now, newest version, how the update stands, and the way to send it (scope 1.5; the prototype's "OTA Firmware"). */
function FirmwareCard({ d }: { d: FleetDevice }) {
  const me = useMe();
  const i = d.info;
  if (!i?.firmware && !i?.latest) return null;
  const word = i.updateStage ? t(`stage_${i.updateStage}`) : d.alert?.kind === 'update' ? d.alert.text : i.updateTo ? t('upAvailable', { v: i.updateTo }) : i.latest && i.firmware ? t('infoUpdateNone') : t('infoNotSent');
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="fwc-t">
      <div className="panel-head"><h2 id="fwc-t">{t('fwcTitle')}</h2></div>
      <div className="panel-body fw-card">
        <dl className="facts"><dt>{t('odNow')}</dt><dd className="mono">{i.firmware ?? t('infoNotSent')}</dd><dt>{t('infoLatest')}</dt><dd className="mono">{i.latest ?? t('infoLatestNone')}</dd><dt>{t('infoUpdate')}</dt><dd><b>{word}</b></dd></dl>
        {i.updateTo && !i.updateStage && can(me, 'ota') && <Link className="btn btn-primary" to={`/updates/new/${d.typeKey}-${i.updateTo}?device=${d.id}`}><Icon name="upload" /> {t('fwcPush')}</Link>}
        {i.updateStage && <progress className="up-bar" aria-label={word} />}
      </div>
    </section>
  );
}

/** The starter code is for the Admin and the device's own vendor; the server checks it again. */
const mayGetStarter = (me: ReturnType<typeof useMe>, vendor?: string | null) => me.role === 'Admin' || (me.role === 'Vendor' && Boolean(vendor) && me.vendor?.trim().toLowerCase() === vendor?.trim().toLowerCase());

function StarterButton({ id, slug, label, quiet }: { id: string; slug: string; label: string; quiet?: boolean }) {
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const get = () => { setErr(''); download(`/devices/${id}/starter-code`, `${slug}.ino`).catch((e: unknown) => setErr(e instanceof ApiError ? e.message : t('downloadFailed'))); };
  return (
    <>
      <button className={`btn ${quiet ? 'btn-quiet' : 'btn-primary'}`} onClick={get}><Icon name="download" /> {label}</button>
      {!quiet && <button className="btn" onClick={() => setOpen(true)}><Icon name="report" /> {t('codeView')}</button>}
      {open && <CodeDialog id={id} slug={slug} onClose={() => setOpen(false)} />}
      {err && <span className="error-box" role="alert">{err}</span>}
    </>
  );
}

/** Until a device has sent its first message: its starter code and how to put it on the board (scope 1.3).
 *  Closed at the bottom of the page; open at once when coming from "Add device" (#connect). */
function ConnectGuide({ id, slug, network }: { id: string; slug: string; network: string }) {
  const me = useMe();
  const password = me.features.devicePasswords && can(me, 'manageDevices');
  const asked = useLocation().hash === '#connect';
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => { if (asked) box.current?.scrollIntoView({ block: 'start' }); }, [asked]);
  return (
    <details ref={box} id="connect" className="panel connect no-print" open={asked || undefined}>
      <summary className="panel-head"><h2>{t('cgTitle')}</h2><p>{t('cgSub')}</p><Icon name="chevron" /></summary>
      <div className="panel-body">
        <ol className="steps">
          <li><b>{t('cgCode')}</b><div>{t('cgCodeText', { file: `${slug}.ino` })}</div><div className="toolbar" style={{ marginTop: 8 }}><StarterButton id={id} slug={slug} label={t('cgDownload')} /></div></li>
          {me.features.devicePasswords && <li><b>{t('cgPassword')}</b><div>{t(password ? 'cgPasswordText' : 'cgPasswordAsk')}</div>{password && <div className="toolbar" style={{ marginTop: 8 }}><ConnectionPassword id={id} slug={slug} /></div>}</li>}
          <li><b>{t('cgFill')}</b><div>{t(network === 'WiFi' ? 'cgFillWifi' : 'cgFillLte')}</div></li>
          <li><b>{t('cgUpload')}</b><div>{t('cgUploadText')}</div></li>
        </ol>
      </div>
    </details>
  );
}

/** QR label for everyone; starter code for the Admin and the device's vendor; Edit for those who may manage devices. */
function DeviceActions({ id, slug, vendor, photo }: { id: string; slug: string; vendor?: string | undefined; photo: boolean }) {
  const me = useMe();
  const starter = mayGetStarter(me, vendor);
  return (
    <div className="toolbar no-print dev-acts">
      {starter && <StarterButton id={id} slug={slug} label={t('starterCode')} quiet />}
      {me.features.devicePasswords && can(me, 'manageDevices') && <ConnectionPassword id={id} slug={slug} />}
      {me.features.qrCodes && <Link className="btn btn-quiet" to={`/devices/${id}/qr`}><Icon name="qr" /> {t('qrButton')}</Link>}
      {me.features.deviceManagement && can(me, 'manageDevices') && <Link className="btn btn-quiet" to={`/manage/devices/${id}/edit`}><Icon name="pen" /> {t('editDevice')}</Link>}
      {!photo && me.features.deviceManagement && can(me, 'manageDevices') && <Link className="btn btn-quiet" to={`/manage/devices/${id}/edit#photo`}><span aria-hidden>📷</span> {t('phAdd')}</Link>}
    </div>
  );
}

/** Keeps a short local trend for the sparkline from live readings plus the last hour of history. */
function InstrumentWithTrend({ deviceId, metricKey, s }: { deviceId: string; metricKey: string; s: ReturnType<typeof shown> }) {
  const [hist, setHist] = useState<number[]>([]);
  const value = s.values[metricKey];
  useEffect(() => {
    const to = new Date();
    const from = new Date(to.getTime() - 3600_000);
    api<ReadingsResponse>('GET', `/devices/${deviceId}/readings?metric=${metricKey}&from=${from.toISOString()}&to=${new Date(to.getTime() + 60_000).toISOString()}&resolution=raw`)
      .then((r) => setHist(r.points.map((p) => p.v).filter((v): v is number => typeof v === 'number').slice(-60)))
      .catch(() => setHist([]));
  }, [deviceId, metricKey]);
  useEffect(() => { if (typeof value === 'number' && s.arrivedAt) setHist((h) => [...h, value].slice(-60)); }, [s.arrivedAt]); // eslint-disable-line react-hooks/exhaustive-deps
  const metric = s.type!.metrics.find((m) => m.key === metricKey)!;
  return <Instrument type={s.type!} metric={metric} value={value} values={s.values} tone={s.tone} history={hist} />;
}

function History({ deviceId, typeKey, limit, now }: { deviceId: string; typeKey: string; limit: FleetDevice['limit']; now: Date }) {
  const type = shown({ typeKey, ...(limit ? { limit } : {}) } as FleetDevice, undefined, now).type!;
  const numeric = type.metrics.filter((m) => m.kind === 'number');
  const { offline } = useOffline();
  const me = useMe();
  const [csvError, setCsvError] = useState('');
  const [metric, setMetric] = useState(type.primary && numeric.some((m) => m.key === type.primary) ? type.primary : numeric[0]?.key ?? '');
  const [range, setRange] = useState<RangeKey>('24h');
  const [custom, setCustom] = useState(() => ({ from: toIstInput(new Date(Date.now() - 3 * 86400_000)), to: toIstInput(new Date()) }));
  const [applied, setApplied] = useState(custom);
  const [data, setData] = useState<ReadingsResponse | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [customError, setCustomError] = useState('');
  const [reload, setReload] = useState(0);

  const window_ = useMemo(() => {
    if (range === 'custom') return { from: fromIstInput(applied.from), to: fromIstInput(applied.to) };
    const to = new Date();
    return { from: new Date(to.getTime() - SPANS[range]), to };
  }, [range, applied, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!metric) return;
    let alive = true;
    setState('loading');
    api<ReadingsResponse>('GET', `/devices/${deviceId}/readings?metric=${metric}&from=${window_.from.toISOString()}&to=${window_.to.toISOString()}`)
      .then((r) => { if (alive) { setData(r); setState('ready'); } })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [deviceId, metric, window_]);

  // The 24-hour view refreshes every minute while open.
  useEffect(() => { if (range !== '24h') return; const id = setInterval(() => setReload((x) => x + 1), 60_000); return () => clearInterval(id); }, [range]);

  if (!numeric.length) return null;
  const m = numeric.find((x) => x.key === metric)!;
  const theme = document.documentElement.dataset.theme ?? 'light';

  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="history-title">
      <div className="panel-head">
        <h2 id="history-title">{t('historyTitle')}</h2>
        {data && state === 'ready' && <p>{data.resolution === 'raw' ? t('historyResolutionRaw') : data.resolution === 'hour' ? t('historyResolutionHour') : t('historyResolutionDay')}</p>}
      </div>
      <div className="panel-body">
        <div className="history-controls">
          <div className="field" style={{ minWidth: 200 }}>
            <label htmlFor="h-metric">{t('historyMetric')}</label>
            <select id="h-metric" className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
              {numeric.map((x) => <option key={x.key} value={x.key}>{x.label}{x.unit ? ` (${x.unit})` : ''}</option>)}
            </select>
          </div>
          <div className="seg" role="group" aria-label="Period">
            {(['1h', '24h', '7d', '30d', 'custom'] as RangeKey[]).map((k) => (
              <button key={k} type="button" aria-pressed={range === k} onClick={() => setRange(k)}>
                {k === '1h' ? t('range1h') : k === '24h' ? t('range24h') : k === '7d' ? t('range7d') : k === '30d' ? t('range30d') : t('rangeCustom')}
              </button>
            ))}
          </div>
          {range === 'custom' && (
            <form className="history-controls" onSubmit={(e) => {
              e.preventDefault();
              if (!(fromIstInput(custom.from) < fromIstInput(custom.to))) { setCustomError('The start must be before the end.'); return; }
              setCustomError('');
              setApplied(custom);
            }}>
              <div className="field"><label htmlFor="h-from">{t('from')} (IST)</label><input id="h-from" className="input" type="datetime-local" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} required /></div>
              <div className="field"><label htmlFor="h-to">{t('to')} (IST)</label><input id="h-to" className="input" type="datetime-local" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} required /></div>
              <button className="btn" type="submit">{t('show')}</button>
              {customError && <p className="error-box" role="alert">{customError}</p>}
            </form>
          )}
        </div>
        {me.features.reports && (
          <div className="toolbar" style={{ margin: '4px 0 8px' }}>
            <button className="btn btn-quiet" disabled={offline} onClick={() => {
              setCsvError('');
              if (window_.to.getTime() - window_.from.getTime() > 31 * 86400_000) { setCsvError(t('readingsCsvTooLong')); return; }
              download(`/devices/${deviceId}/readings.csv?from=${window_.from.toISOString()}&to=${window_.to.toISOString()}`, 'readings.csv').catch((e: unknown) => setCsvError(e instanceof ApiError ? e.message : t('loadFailed')));
            }}><Icon name="download" /> {t('readingsCsv')}</button>
            {csvError && <span className="error-box" role="alert">{csvError}</span>}
          </div>
        )}
        {data && state === 'ready' && data.points.length > 0 && Date.parse(data.points[0]!.t) - Date.parse(data.from) > (Date.parse(data.to) - Date.parse(data.from)) * 0.1 && (
          <p className="muted" style={{ fontSize: 14.5, margin: '0 0 8px' }}>{t('historyStarts', { time: formatDateTime(data.points[0]!.t) })}</p>
        )}
        <div className="chart-box" aria-busy={state === 'loading'}>
          {state === 'error' ? (
            <div className="empty" role="alert">{offline ? t('offlineNeedsConnection') : t('historyFailed')}</div>
          ) : data && data.points.length === 0 && state === 'ready' ? (
            <div className="empty">{t('historyEmpty')}</div>
          ) : data ? (
            <HistoryChart points={data.points} from={data.from} to={data.to} unit={m.unit} decimals={m.decimals} {...(type.limit?.metric === metric ? { limit: type.limit } : {})} label={m.label} theme={theme} />
          ) : (
            <div className="empty">{t('historyLoading')}</div>
          )}
        </div>
      </div>
    </section>
  );
}
