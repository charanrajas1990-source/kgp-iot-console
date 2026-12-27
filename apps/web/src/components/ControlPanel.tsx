import { useEffect, useRef, useState, type FormEvent } from 'react';
import { can, formatDateTime, type CommandDto, type CommandStatus, type ControlActionInfo, type ControlInfo, type Connectivity, type DeviceMode, type FleetDevice, type ScheduleListDto } from '@kgp/shared';
import { api, ApiError } from '../lib/api.ts';
import { useLive, useNow } from '../lib/live.ts';
import { useOffline } from '../lib/offline.ts';
import { useMe } from '../lib/auth.tsx';
import { useLoad } from '../lib/useLoad.ts';
import { checkTimes, ownSchedule, saveTimes, startTimes, TimesFields, type Times } from './AutoTimes.tsx';
import { Icon } from './Icon.tsx';
import { t, type StringKey } from '../lib/strings.ts';
import { Dialog, FormErrors } from './Dialog.tsx';

const WORD: Record<CommandStatus, StringKey> = {
  sending: 'cmdSending', waiting: 'cmdWaiting', confirmed: 'cmdConfirmed', sent_unconfirmed: 'cmdSentUnconfirmed',
  no_reply: 'cmdNoReply', replied_late: 'cmdRepliedLate', failed: 'cmdFailed',
};
const OPEN: CommandStatus[] = ['sending', 'waiting'];

/** A command's state in words with a shape. Neutral marks: these are not device states. */
export function CommandStatusText({ c, now }: { c: Pick<CommandDto, 'status' | 'deadline'>; now: Date }) {
  const left = Math.max(0, Math.ceil((Date.parse(c.deadline) - now.getTime()) / 1000));
  const cls = c.status === 'confirmed' ? 'mark mark-ok' : OPEN.includes(c.status) ? 'mark mark-wait' : c.status === 'sent_unconfirmed' ? 'mark mark-half' : 'mark mark-bad';
  return <span className={cls}>{c.status === 'waiting' ? t('cmdWaitingFor', { s: left }) : t(WORD[c.status])}</span>;
}

export function ControlPanel({ deviceId, deviceName, typeLabel, conn, mode, device }: { device: FleetDevice; deviceId: string; deviceName: string; typeLabel: string; conn: Connectivity; mode?: DeviceMode | undefined }) {
  const live = useLive();
  const now = useNow(1000);
  const { offline } = useOffline();
  const [info, setInfo] = useState<ControlInfo | null>(null);
  const [loadError, setLoadError] = useState('');
  const [current, setCurrent] = useState<CommandDto | null>(null);
  const [picked, setPicked] = useState<ControlActionInfo | null>(null);

  const load = () => api<ControlInfo>('GET', `/devices/${deviceId}/control`)
    .then((r) => { setInfo(r); setLoadError(''); if (r.pending) setCurrent((c) => (c && c.id === r.pending!.id ? c : r.pending!)); })
    .catch((e: unknown) => setLoadError(e instanceof ApiError ? e.message : t('loadFailed')));

  useEffect(() => { void load(); const id = setInterval(load, 15_000); return () => clearInterval(id); }, [deviceId, conn]); // eslint-disable-line react-hooks/exhaustive-deps

  // Status changes arrive over the live connection; the server is the only source.
  const liveCurrent = current ? live.commands.get(current.id) ?? current : null;
  const finished = liveCurrent && !OPEN.includes(liveCurrent.status);
  useEffect(() => { if (finished) void load(); }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  // If the live connection drops, ask the server directly while a command is open.
  useEffect(() => {
    if (!liveCurrent || !OPEN.includes(liveCurrent.status)) return;
    const id = setInterval(() => {
      api<{ command: CommandDto }>('GET', `/commands/${liveCurrent.id}`).then((r) => { live.commands.set(r.command.id, r.command); setCurrent(r.command); }).catch(() => undefined);
    }, 2000);
    return () => clearInterval(id);
  }, [liveCurrent?.id, liveCurrent?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!info && offline) {
    // No saved copy of controls is ever kept: show that control is off, not an error.
    return (
      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="control-title">
        <div className="panel-head"><h2 id="control-title">{t('controlTitle')}</h2></div>
        <div className="panel-body"><div className="warn-box" role="status">{t('controlBrowserOffline')}</div></div>
      </section>
    );
  }
  if (loadError && !info) return <section className="panel panel-body" role="alert">{loadError}</section>;
  if (!info) return null;
  if (!info.controllable && !info.actions.length) return null;

  const pending = liveCurrent && OPEN.includes(liveCurrent.status) ? liveCurrent : null;
  const history = info.recent.map((c) => live.commands.get(c.id) ?? c);
  if (liveCurrent && !history.some((c) => c.id === liveCurrent.id)) history.unshift(liveCurrent);
  const blocked = offline ? t('controlBrowserOffline') : info.blocked;

  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby="control-title">
      <div className="panel-head"><h2 id="control-title">{t('controlTitle')}</h2><p>{t('controlSub')}</p></div>
      <div className="panel-body" style={{ display: 'grid', gap: 12 }}>
        {!info.mayControl ? (
          <p className="muted">{t('controlViewOnly')}</p>
        ) : (
          <>
            {blocked && <div className="warn-box" role="status">{blocked}</div>}
            {info.mode === 'legacy' && info.controllable && <div className="info-box">{t('controlLegacyNote')}</div>}
            <div className="control-row" role="group" aria-label={t('controlTitle')}>
              {info.actions.map((a) => {
                const disabled = !a.allowed || Boolean(blocked) || Boolean(pending);
                return (
                  <div key={a.action} className="control-btn">
                    <button type="button" className={`btn ${a.action === 'reboot' ? '' : 'btn-control'}`} {...(a.action === 'reboot' ? {} : { 'aria-pressed': mode === a.action })} disabled={disabled} onClick={() => setPicked(a)} aria-describedby={a.why ? `why-${a.action}` : undefined}>
                      <Icon name={a.action === 'on' ? 'play' : a.action === 'off' ? 'pause' : 'refresh'} /> {a.label}
                    </button>
                    {!a.why && a.action !== 'reboot' && <small>{a.action === 'auto' && device.scheduleText ? device.scheduleText : t(a.action === 'auto' ? 'ctlAuto' : a.action === 'on' ? 'ctlOn' : 'ctlOff')}</small>}
                    {a.why && <small id={`why-${a.action}`}>{a.why}</small>}
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div role="status" aria-live="polite" className="cmd-status">
          {liveCurrent && (
            <>
              <b style={{ marginRight: 10 }}>{liveCurrent.actionLabel}</b><CommandStatusText c={liveCurrent} now={now} />
              {liveCurrent.detail && <p className="muted" style={{ margin: '4px 0 0', fontSize: 15 }}>{liveCurrent.detail}</p>}
              {pending && <p className="muted" style={{ margin: '4px 0 0', fontSize: 15 }}>{t('controlPending', { label: pending.actionLabel })}</p>}
            </>
          )}
        </div>
      </div>
      <CommandHistory items={history} now={now} />
      {picked && (
        <SendDialog
          action={picked} device={device} deviceId={deviceId} deviceName={deviceName} typeLabel={typeLabel}
          strong={info.strongWarning && picked.action !== 'reboot'}
          onClose={() => setPicked(null)}
          onSent={(c) => { live.commands.set(c.id, c); setCurrent(c); setPicked(null); void load(); }}
        />
      )}
    </section>
  );
}

function SendDialog({ action, device, deviceId, deviceName, typeLabel, strong, onClose, onSent }: {
  action: ControlActionInfo; device: FleetDevice; deviceId: string; deviceName: string; typeLabel: string; strong: boolean;
  onClose: () => void; onSent: (c: CommandDto) => void;
}) {
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [accept, setAccept] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const errRef = useRef<HTMLDivElement>(null);
  // Auto needs times to follow: they can be set right here, for this device (scope 1.8).
  const me = useMe();
  const isAuto = action.action === 'auto' && me.features.schedules;
  const schedules = useLoad<ScheduleListDto>(isAuto ? '/schedules' : null);
  const own = ownSchedule(schedules.data, deviceId);
  const mayTimes = isAuto && Boolean(schedules.data?.mayEdit) && can(me, 'editSchedules');
  const [setting, setSetting] = useState<boolean | null>(null);
  const [times, setTimes] = useState<Times | null>(null);
  // With no schedule yet, the times are asked for at once.
  const withTimes = mayTimes && (setting ?? !device.scheduleText);
  const value = times ?? startTimes(own);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const problems: string[] = [];
    if (reason.trim().length < 3) problems.push('Write a short reason (at least 3 characters).');
    if (!password) problems.push('Enter your password.');
    if (strong && !accept) problems.push(t('sendWarningAccept'));
    if (withTimes) problems.push(...checkTimes(value));
    if (problems.length) { setErrors(problems); errRef.current?.focus(); return; }
    setBusy(true); setErrors([]);
    try {
      if (withTimes) { await saveTimes(device, own, value, { password, reason: reason.trim() }); setSetting(false); schedules.reload(); }
      const r = await api<{ command: CommandDto }>('POST', `/devices/${deviceId}/commands`, { action: action.action, reason, password, ...(strong ? { acceptWarning: true } : {}) });
      onSent(r.command);
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
      setPassword('');
      setTimeout(() => errRef.current?.focus(), 0);
    } finally { setBusy(false); }
  };

  return (
    <Dialog open title={t('sendTitle', { label: action.label, name: deviceName })} onClose={onClose} role={strong ? 'alertdialog' : 'dialog'}
      footer={<><button className="btn" type="button" onClick={onClose}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="send-form" disabled={busy}>{busy ? t('cmdSending') : t('sendButton', { label: action.label })}</button></>}>
      <form id="send-form" className="form" onSubmit={submit} noValidate>
        <div ref={errRef} tabIndex={-1}><FormErrors errors={errors} /></div>
        {isAuto && (
          <fieldset className="field auto-times">
            <legend>{t('atWhich')}</legend>
            {mayTimes ? <>
              <label className="check"><input type="radio" name="at-which" checked={!withTimes} onChange={() => setSetting(false)} /> {device.scheduleText ? t('atKeep', { text: device.scheduleText }) : t('atNone')}</label>
              <label className="check"><input type="radio" name="at-which" checked={withTimes} onChange={() => setSetting(true)} /> {t('atSet')}</label>
              {withTimes && <TimesFields id="at" value={value} onChange={setTimes} d={device} applies />}
            </> : <p>{device.scheduleText ? t('atKeep', { text: device.scheduleText }) : t('atNoneAsk')}</p>}
          </fieldset>
        )}
        {strong && (
          <div className="warn-box warn-strong">
            <p style={{ margin: 0 }}>{t('sendWarningStrong', { type: typeLabel })}</p>
            <label className="check" style={{ marginTop: 8 }}><input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} /> {t('sendWarningAccept')}</label>
          </div>
        )}
        <div className="field">
          <label htmlFor="cmd-reason">{t('sendReason')}</label>
          <textarea id="cmd-reason" className="input" rows={2} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby="cmd-reason-h" autoFocus />
          <span className="hint" id="cmd-reason-h">{t('sendReasonHint')}</span>
        </div>
        <div className="field">
          <label htmlFor="cmd-pw">{t('sendPassword')}</label>
          <input id="cmd-pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} aria-describedby="cmd-pw-h" />
          <span className="hint" id="cmd-pw-h">{t('sendPasswordHint')}</span>
        </div>
        <p className="hint muted" style={{ margin: 0 }}>{t('sendNoQueue')}</p>
      </form>
    </Dialog>
  );
}

function CommandHistory({ items, now }: { items: CommandDto[]; now: Date }) {
  return (
    <div style={{ borderTop: '1px solid var(--line)' }}>
      <h3 className="sub-head">{t('cmdHistory')}</h3>
      {items.length === 0 ? <p className="muted panel-body" style={{ paddingTop: 0 }}>{t('cmdHistoryEmpty')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{t('cmdHistory')}</caption>
          <thead><tr><th scope="col">{t('colWhen')}</th><th scope="col">{t('colCommand')}</th><th scope="col">{t('colStatus2')}</th><th scope="col">{t('colBy')}</th><th scope="col">{t('colReason')}</th></tr></thead>
          <tbody>
            {items.slice(0, 20).map((c) => (
              <tr key={c.id}>
                <td data-label={t('colWhen')} className="num" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(c.createdAt)}</td>
                <td className="primary-cell"><b>{c.actionLabel}</b></td>
                <td data-label={t('colStatus2')}><CommandStatusText c={c} now={now} />{c.detail && <small style={{ whiteSpace: 'normal', fontFamily: 'inherit' }}>{c.detail}</small>}</td>
                <td data-label={t('colBy')}>{c.userName}</td>
                <td data-label={t('colReason')} style={{ overflowWrap: 'anywhere' }}>{c.reason}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
