import { useState, type FormEvent } from 'react';
import {
  formatDateTime, WEEKDAYS,
  type CalendarDay, type ApprovalDto, type Confirmation, type ScheduledRebootDto, type ScheduleListDto, type ScheduleShape, type ScheduleTarget, type TimeSpec,
} from '@kgp/shared';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { api, ApiError } from '../lib/api.ts';
import { useMe } from '../lib/auth.tsx';
import { useApprovalSent } from '../lib/approvals.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

/** What the forms choose from: devices, types and locations the person looks after. */
export interface AutomationOptions {
  sites: { id: string; name: string }[];
  types: { key: string; label: string; controllable: boolean; metrics: { key: string; label: string; unit: string; text: boolean }[] }[];
  devices: { id: string; name: string; typeKey: string; siteId: string; controllable: boolean; reboot: boolean }[];
}

type Row = ScheduleListDto['schedules'][number];
type Draft = ScheduleShape & { id?: string };

const blank = (): Draft => ({
  name: '', target: { kind: 'type', typeKey: 'street_light' }, days: [0, 1, 2, 3, 4, 5, 6],
  on: { kind: 'sunset', offsetMin: 0 }, off: { kind: 'sunrise', offsetMin: 0 }, exceptions: [], enabled: true,
});

const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

function TimeField({ id, label, value, onChange }: { id: string; label: string; value: TimeSpec; onChange: (v: TimeSpec) => void }) {
  return (
    <fieldset className="field">
      <legend>{label}</legend>
      <div className="toolbar">
        <label className="sr-only" htmlFor={`${id}-k`}>{t('schedWhen', { which: label })}</label>
        <select id={`${id}-k`} className="select" value={value.kind}
          onChange={(e) => onChange(e.target.value === 'fixed' ? { kind: 'fixed', time: '18:00' } : { kind: e.target.value as 'sunrise' | 'sunset', offsetMin: 0 })}>
          <option value="fixed">{t('schedFixed')}</option>
          <option value="sunset">{t('schedSunset')}</option>
          <option value="sunrise">{t('schedSunrise')}</option>
        </select>
        {value.kind === 'fixed' ? (
          <>
            <label className="sr-only" htmlFor={`${id}-t`}>{t('schedTime', { which: label })}</label>
            <input id={`${id}-t`} className="input" type="time" value={value.time} onChange={(e) => onChange({ kind: 'fixed', time: e.target.value })} />
          </>
        ) : (
          <>
            <label htmlFor={`${id}-o`}>{t('schedShift')}</label>
            <input id={`${id}-o`} className="input" type="number" inputMode="numeric" min={-180} max={180} step={1} style={{ width: 110 }}
              value={value.offsetMin} onChange={(e) => onChange({ kind: value.kind, offsetMin: Math.trunc(Number(e.target.value) || 0) })} aria-describedby={`${id}-oh`} />
          </>
        )}
      </div>
      {value.kind !== 'fixed' && <span className="hint" id={`${id}-oh`}>{t('schedShiftHint')}</span>}
    </fieldset>
  );
}

function TargetField({ value, onChange, opts }: { value: ScheduleTarget; onChange: (v: ScheduleTarget) => void; opts: AutomationOptions }) {
  const types = opts.types.filter((x) => x.controllable);
  const devices = opts.devices.filter((d) => d.controllable);
  return (
    <fieldset className="field">
      <legend>{t('schedTarget')}</legend>
      <div className="toolbar">
        <label className="sr-only" htmlFor="sc-tk">{t('schedTargetKind')}</label>
        <select id="sc-tk" className="select" value={value.kind} onChange={(e) => {
          const k = e.target.value;
          onChange(k === 'device' ? { kind: 'device', deviceId: devices[0]?.id ?? '' } : k === 'site' ? { kind: 'site', siteId: opts.sites[0]?.id ?? '' } : { kind: 'type', typeKey: types[0]?.key ?? '' });
        }}>
          <option value="type">{t('schedByType')}</option>
          <option value="site">{t('schedBySite')}</option>
          <option value="device">{t('schedByDevice')}</option>
        </select>
        {value.kind === 'device' && (
          <><label className="sr-only" htmlFor="sc-dev">{t('colDevice')}</label>
            <select id="sc-dev" className="select" value={value.deviceId} onChange={(e) => onChange({ kind: 'device', deviceId: e.target.value })}>
              {devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select></>
        )}
        {value.kind === 'type' && (
          <><label className="sr-only" htmlFor="sc-type">{t('fType')}</label>
            <select id="sc-type" className="select" value={value.typeKey} onChange={(e) => onChange({ ...value, typeKey: e.target.value })}>
              {types.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select>
            <label className="sr-only" htmlFor="sc-tsite">{t('fSite')}</label>
            <select id="sc-tsite" className="select" value={value.siteId ?? ''} onChange={(e) => onChange({ kind: 'type', typeKey: value.typeKey, ...(e.target.value ? { siteId: e.target.value } : {}) })}>
              <option value="">{t('schedEverySite')}</option>
              {opts.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></>
        )}
        {value.kind === 'site' && (
          <><label className="sr-only" htmlFor="sc-site">{t('fSite')}</label>
            <select id="sc-site" className="select" value={value.siteId} onChange={(e) => onChange({ kind: 'site', siteId: e.target.value })}>
              {opts.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></>
        )}
      </div>
    </fieldset>
  );
}

function ScheduleForm({ draft, setDraft, opts }: { draft: Draft; setDraft: (d: Draft) => void; opts: AutomationOptions }) {
  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  return (
    <div className="form">
      <div className="field">
        <label htmlFor="sc-name">{t('schedName')}</label>
        <input id="sc-name" className="input" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <TargetField value={draft.target} onChange={(target) => set({ target })} opts={opts} />
      <fieldset className="field">
        <legend>{t('schedDays')}</legend>
        <div className="toolbar">
          {WEEKDAYS.map((d, i) => (
            <label key={d} className="check">
              <input type="checkbox" checked={draft.days.includes(i)} onChange={(e) => set({ days: e.target.checked ? [...draft.days, i].sort() : draft.days.filter((x) => x !== i) })} /> {d}
            </label>
          ))}
        </div>
      </fieldset>
      <TimeField id="sc-on" label={t('schedOn')} value={draft.on} onChange={(on) => set({ on })} />
      <TimeField id="sc-off" label={t('schedOff')} value={draft.off} onChange={(off) => set({ off })} />
      <fieldset className="field">
        <legend>{t('schedExceptions')}</legend>
        <span className="hint">{t('schedExceptionsHint')}</span>
        {draft.exceptions.map((x, i) => {
          const upd = (patch: Partial<typeof x>) => set({ exceptions: draft.exceptions.map((y, j) => (j === i ? { ...y, ...patch } : y)) });
          return (
            <div key={i} className="exception-row">
              <div className="toolbar">
                <label htmlFor={`ex-d-${i}`}>{t('schedExDate')}</label>
                <input id={`ex-d-${i}`} className="input" type="date" value={x.date} onChange={(e) => upd({ date: e.target.value })} />
                <label className="check"><input type="checkbox" checked={!x.on} onChange={(e) => upd(e.target.checked ? { on: undefined, off: undefined } : { on: draft.on, off: draft.off })} /> {t('schedExSkip')}</label>
                <label htmlFor={`ex-n-${i}`}>{t('schedExNote')}</label>
                <input id={`ex-n-${i}`} className="input" value={x.note ?? ''} maxLength={80} onChange={(e) => upd({ note: e.target.value })} />
                <button type="button" className="btn" onClick={() => set({ exceptions: draft.exceptions.filter((_, j) => j !== i) })}>{t('remove')}</button>
              </div>
              {x.on && x.off && (
                <>
                  <TimeField id={`ex-on-${i}`} label={t('schedOn')} value={x.on} onChange={(on) => upd({ on })} />
                  <TimeField id={`ex-off-${i}`} label={t('schedOff')} value={x.off} onChange={(off) => upd({ off })} />
                </>
              )}
            </div>
          );
        })}
        <div><button type="button" className="btn" onClick={() => set({ exceptions: [...draft.exceptions, { date: todayIst() }] })}><Icon name="plus" /> {t('schedAddException')}</button></div>
      </fieldset>
      <label className="check"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {t('schedEnabled')}</label>
    </div>
  );
}

function Calendar() {
  const [month, setMonth] = useState(todayIst().slice(0, 7));
  const { data, error, reload } = useLoad<{ days: CalendarDay[] }>(`/schedules/calendar?month=${month}`);
  const first = data?.days[0];
  const lead = first ? (new Date(`${first.date}T00:00:00Z`).getUTCDay() + 6) % 7 : 0;
  return (
    <section className="panel" aria-labelledby="cal-h">
      <div className="panel-head">
        <h2 id="cal-h">{t('schedCalendar')}</h2>
        <div className="toolbar">
          <label htmlFor="cal-m">{t('schedMonth')}</label>
          <input id="cal-m" className="input" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </div>
      </div>
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <ol className="calendar" aria-label={t('schedCalendar')}>
          {WEEKDAYS.map((d) => <li key={d} className="cal-head" aria-hidden="true">{d}</li>)}
          {Array.from({ length: lead }, (_, i) => <li key={`pad${i}`} className="cal-pad" aria-hidden="true" />)}
          {data.days.map((d) => (
            <li key={d.date} className={`cal-day${d.date === todayIst() ? ' cal-today' : ''}`}>
              <b className="cal-date">{formatDateTime(`${d.date}T06:30:00Z`).split(',')[0]}</b>
              {d.items.length === 0 ? <span className="muted">{t('schedNothing')}</span> : (
                <ul>
                  {d.items.map((it) => (
                    <li key={it.scheduleId}>
                      <span className="cal-name">{it.name}</span> <span className="mono">{it.text}</span>
                      {it.exception && <span className="cal-ex">{it.exception}</span>}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function RebootSchedules({ opts, mayGroup }: { opts: AutomationOptions; mayGroup: boolean }) {
  const { data, error, reload } = useLoad<{ reboots: ScheduledRebootDto[] }>('/reboots/scheduled');
  const [adding, setAdding] = useState<{ siteId: string; typeKey: string; at: string } | null>(null);
  const [asking, setAsking] = useState<'add' | ScheduledRebootDto | null>(null);
  const [flash, setFlash] = useState('');
  const sent = useApprovalSent();
  const rebootTypes = opts.types.filter((x) => opts.devices.some((d) => d.typeKey === x.key && d.reboot));
  const confirm = async (c: Confirmation) => {
    if (asking === 'add' && adding) {
      const r = await api<{ approval?: ApprovalDto }>('POST', '/reboots/scheduled', { ...(adding.siteId ? { siteId: adding.siteId } : {}), ...(adding.typeKey ? { typeKey: adding.typeKey } : {}), at: new Date(`${adding.at}:00+05:30`).toISOString(), confirm: c });
      if (sent(r)) return;
      setFlash(t('rebootScheduledOk'));
      setAdding(null);
    } else if (asking && asking !== 'add') {
      await api('POST', `/reboots/scheduled/${asking.id}/cancel`, { confirm: c });
      setFlash(t('rebootCancelledOk'));
    }
    setAsking(null);
    reload();
  };
  return (
    <section className="panel" aria-labelledby="rb-h" style={{ marginTop: 16 }}>
      <div className="panel-head">
        <h2 id="rb-h">{t('rebootScheduledTitle')}</h2>
        {mayGroup && <button className="btn" onClick={() => setAdding({ siteId: '', typeKey: '', at: '' })}><Icon name="plus" /> {t('rebootScheduleGroup')}</button>}
      </div>
      <Flash text={flash} />
      {adding && (
        <form className="form" onSubmit={(e) => { e.preventDefault(); setAsking('add'); }} style={{ padding: '0 16px 16px' }}>
          <div className="toolbar">
            <div className="field"><label htmlFor="rb-site">{t('fSite')}</label>
              <select id="rb-site" className="select" value={adding.siteId} onChange={(e) => setAdding({ ...adding, siteId: e.target.value })}>
                <option value="">{t('allSites')}</option>{opts.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
            <div className="field"><label htmlFor="rb-type">{t('fType')}</label>
              <select id="rb-type" className="select" value={adding.typeKey} onChange={(e) => setAdding({ ...adding, typeKey: e.target.value })}>
                <option value="">{t('allTypes')}</option>{rebootTypes.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select></div>
            <div className="field"><label htmlFor="rb-at">{t('rebootAt')}</label>
              <input id="rb-at" className="input" type="datetime-local" required value={adding.at} onChange={(e) => setAdding({ ...adding, at: e.target.value })} /></div>
          </div>
          <div className="toolbar"><button className="btn btn-primary" type="submit" disabled={!adding.at}>{t('rebootScheduleBtn')}</button><button className="btn" type="button" onClick={() => setAdding(null)}>{t('cancel')}</button></div>
        </form>
      )}
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.reboots.length === 0 ? <p className="empty-line">{t('rebootNoneScheduled')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{t('rebootScheduledTitle')}</caption>
          <thead><tr><th scope="col">{t('rebootAt')}</th><th scope="col">{t('rebootWhat')}</th><th scope="col">{t('colStatus')}</th><th scope="col">{t('colBy')}</th><th scope="col"><span className="sr-only">{t('cancel')}</span></th></tr></thead>
          <tbody>
            {data.reboots.map((r) => (
              <tr key={r.id}>
                <td className="primary-cell"><b>{formatDateTime(r.at)}</b></td>
                <td data-label={t('rebootWhat')}><span>{r.targetText}<br /><span className="muted">{r.reason}</span></span></td>
                <td data-label={t('colStatus')}>{r.status === 'pending' ? t('rebootPending') : r.status === 'cancelled' ? t('rebootCancelled', { name: r.cancelledByName ?? '' }) : r.result ?? t('rebootDone')}</td>
                <td data-label={t('colBy')}>{r.createdByName}</td>
                <td className="actions">{r.status === 'pending' && <button className="btn" onClick={() => setAsking(r)} aria-label={`${t('rebootCancel')}: ${r.targetText}`}>{t('rebootCancel')}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <ConfirmDialog open={asking !== null} title={asking === 'add' ? t('rebootScheduleBtn') : t('rebootCancel')} action={asking === 'add' ? t('rebootScheduleBtn') : t('rebootCancel')}
        body={<p>{asking === 'add' ? t('rebootScheduleBody') : t('rebootCancelBody')}</p>} onClose={() => setAsking(null)} onConfirm={confirm} />
    </section>
  );
}

export function Schedules() {
  const me = useMe();
  const { data, error, reload } = useLoad<ScheduleListDto>('/schedules');
  const { data: opts } = useLoad<AutomationOptions>('/automation/options');
  const [tab, setTab] = useState<'list' | 'calendar'>('list');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState<'save' | Row | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [flash, setFlash] = useState('');

  const edit = (r?: Row) => {
    setErrors([]);
    setDraft(r ? { id: r.id, name: r.name, target: r.target, days: r.days, on: r.on, off: r.off, exceptions: r.exceptions, enabled: r.enabled } : blank());
  };
  const check = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const missing: string[] = [];
    if (draft.name.trim().length < 2) missing.push(t('schedNameMissing'));
    if (!draft.days.length) missing.push(t('schedDaysMissing'));
    setErrors(missing);
    if (!missing.length) setAsking('save');
  };
  const confirm = async (c: Confirmation) => {
    if (asking === 'save' && draft) {
      const { id, ...body } = draft;
      try {
        const r = await api<{ sentTo: number; notSent: number }>(id ? 'PUT' : 'POST', id ? `/schedules/${id}` : '/schedules', { ...body, confirm: c });
        setFlash(t('schedSaved', { name: draft.name.trim(), sent: r.sentTo, notSent: r.notSent }));
        setDraft(null);
      } catch (err) {
        // Field problems belong next to the form; password problems stay in the confirmation.
        if (err instanceof ApiError && err.status === 400) { setErrors(err.all); setAsking(null); return; }
        throw err;
      }
    } else if (asking && asking !== 'save') {
      await api('POST', `/schedules/${asking.id}/delete`, { confirm: c });
      setFlash(t('schedDeleted', { name: asking.name }));
    }
    setAsking(null);
    reload();
  };

  return (
    <>
      <PageHead title={t('schedTitle')} lede={t('schedLede')}
        actions={data?.mayEdit && opts ? <button className="btn btn-primary" onClick={() => edit()}><Icon name="plus" /> {t('schedAdd')}</button> : undefined} />
      <Flash text={flash} />
      <div className="seg" role="group" aria-label={t('schedView')} style={{ marginBottom: 12 }}>
        <button aria-pressed={tab === 'list'} onClick={() => setTab('list')}>{t('schedList')}</button>
        <button aria-pressed={tab === 'calendar'} onClick={() => setTab('calendar')}>{t('schedCalendar')}</button>
      </div>
      {tab === 'calendar' ? <Calendar /> : error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.schedules.length === 0 ? (
        <div className="panel empty"><h3>{t('schedNone')}</h3><p>{t('schedNoneHint')}</p></div>
      ) : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('schedTitle')}</caption>
            <thead><tr><th scope="col">{t('schedName')}</th><th scope="col">{t('schedTarget')}</th><th scope="col">{t('schedToday')}</th><th scope="col">{t('schedDays')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {data.schedules.map((s) => (
                <tr key={s.id}>
                  <td className="primary-cell"><b>{s.name}</b>{!s.enabled && <> <span className="mark mark-half">{t('schedIsOff')}</span></>}{s.exceptions.length > 0 && <><br /><span className="muted">{t('schedExCount', { n: s.exceptions.length })}</span></>}</td>
                  <td data-label={t('schedTarget')}><span>{s.targetText}<br /><span className="muted">{t('schedDeviceCount', { n: s.deviceCount })}</span></span></td>
                  <td data-label={t('schedToday')}>{s.todayText}</td>
                  <td data-label={t('schedDays')}>{s.days.length === 7 ? t('schedEveryDay') : s.days.map((d) => WEEKDAYS[d]).join(', ')}</td>
                  <td className="actions">{data.mayEdit && opts && (
                    <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn" onClick={() => edit(s)} aria-label={`${t('edit')}: ${s.name}`}>{t('edit')}</button>
                      <button className="btn btn-danger" onClick={() => setAsking(s)} aria-label={`${t('deleteWord')}: ${s.name}`}>{t('deleteWord')}</button>
                    </div>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {opts && (me.role === 'Admin' || me.role === 'Vendor') && <RebootSchedules opts={opts} mayGroup />}

      <Dialog open={draft !== null && asking === null} title={draft?.id ? t('schedEdit') : t('schedAdd')} onClose={() => setDraft(null)}
        footer={<><button className="btn" type="button" onClick={() => setDraft(null)}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="sched-form">{t('schedSave')}</button></>}>
        <form id="sched-form" onSubmit={check} noValidate>
          <FormErrors errors={errors} />
          {draft && opts && <ScheduleForm draft={draft} setDraft={setDraft} opts={opts} />}
        </form>
      </Dialog>
      <ConfirmDialog open={asking !== null} title={asking === 'save' ? t('schedSave') : t('deleteWord')} action={asking === 'save' ? t('schedSave') : t('deleteWord')} danger={asking !== 'save'}
        body={<p>{asking === 'save' ? t('schedConfirmBody') : t('schedDeleteBody')}</p>} onClose={() => setAsking(null)} onConfirm={confirm} />
    </>
  );
}
