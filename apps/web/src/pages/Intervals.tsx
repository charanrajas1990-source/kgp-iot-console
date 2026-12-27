import { useState, type FormEvent } from 'react';
import { secondsText, type Confirmation, type TypeIntervalDto } from '@kgp/shared';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { api, ApiError } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

type Draft = { typeKey: string; label: string; live: string; idle: string; from: string; to: string; reset?: boolean };

export function windowText(p: { liveFrom?: string; liveTo?: string }): string {
  return p.liveFrom && p.liveTo ? t('ivWindow', { from: p.liveFrom, to: p.liveTo }) : t('ivAlways');
}

/** Reporting speeds per device type (scope 1.9). Admin only. */
export function Intervals() {
  const { data, error, reload } = useLoad<{ types: TypeIntervalDto[] }>('/intervals');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [flash, setFlash] = useState('');

  const check = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const live = Number(draft.live);
    const idle = Number(draft.idle);
    const missing: string[] = [];
    if (!Number.isInteger(live) || live < 5) missing.push(t('ivLiveBad'));
    if (!Number.isInteger(idle) || idle < live) missing.push(t('ivIdleBad'));
    if (Boolean(draft.from) !== Boolean(draft.to)) missing.push(t('ivWindowBad'));
    setErrors(missing);
    if (!missing.length) setAsking(true);
  };
  const confirm = async (c: Confirmation) => {
    if (!draft) return;
    const plan = draft.reset ? null : { liveSec: Number(draft.live), idleSec: Number(draft.idle), ...(draft.from && draft.to ? { liveFrom: draft.from, liveTo: draft.to } : {}) };
    try {
      const r = await api<{ updated: number; sentTo: number }>('PUT', `/intervals/${draft.typeKey}`, { plan, confirm: c });
      setFlash(t('ivSaved', { type: draft.label, n: r.updated, sent: r.sentTo }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) { setErrors(err.all); setAsking(false); setDraft({ ...draft, reset: false }); return; }
      throw err;
    }
    setAsking(false);
    setDraft(null);
    reload();
  };

  return (
    <>
      <PageHead title={t('ivTitle')} lede={t('ivLede')} />
      <Flash text={flash} />
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('ivTitle')}</caption>
            <thead><tr><th scope="col">{t('fType')}</th><th scope="col">{t('ivFamily')}</th><th scope="col" className="n">{t('ivLive')}</th><th scope="col" className="n">{t('ivIdle')}</th><th scope="col">{t('ivWhen')}</th><th scope="col" className="n">{t('colDevices')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {data.types.map((x) => (
                <tr key={x.typeKey}>
                  <td className="primary-cell"><b>{x.label}</b>{x.changed && <> <span className="mark mark-half">{t('ivChanged')}</span></>}</td>
                  <td data-label={t('ivFamily')}>{x.family}</td>
                  <td className="n" data-label={t('ivLive')}>{secondsText(x.plan.liveSec)}</td>
                  <td className="n" data-label={t('ivIdle')}>{secondsText(x.plan.idleSec)}</td>
                  <td data-label={t('ivWhen')}>{windowText(x.plan)}</td>
                  <td className="n" data-label={t('colDevices')}>{x.deviceCount}</td>
                  <td className="actions"><button className="btn" aria-label={`${t('edit')}: ${x.label}`} onClick={() => { setErrors([]); setDraft({ typeKey: x.typeKey, label: x.label, live: String(x.plan.liveSec), idle: String(x.plan.idleSec), from: x.plan.liveFrom ?? '', to: x.plan.liveTo ?? '' }); }}>{t('edit')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <Dialog open={draft !== null && !asking} title={draft ? t('ivEditTitle', { type: draft.label }) : ''} onClose={() => setDraft(null)}
        footer={<><button className="btn" type="button" onClick={() => setDraft(null)}>{t('cancel')}</button>
          <button className="btn" type="button" onClick={() => { if (draft) { setDraft({ ...draft, reset: true }); setAsking(true); } }}>{t('ivReset')}</button>
          <button className="btn btn-primary" type="submit" form="iv-form">{t('save')}</button></>}>
        {draft && (
          <form id="iv-form" className="form" onSubmit={check} noValidate>
            <FormErrors errors={errors} />
            <div className="field"><label htmlFor="iv-live">{t('ivLiveSec')}</label>
              <input id="iv-live" className="input" type="number" min={5} value={draft.live} onChange={(e) => setDraft({ ...draft, live: e.target.value })} /></div>
            <div className="field"><label htmlFor="iv-idle">{t('ivIdleSec')}</label>
              <input id="iv-idle" className="input" type="number" min={5} value={draft.idle} onChange={(e) => setDraft({ ...draft, idle: e.target.value })} /></div>
            <fieldset className="field">
              <legend>{t('ivWindowLegend')}</legend>
              <div className="toolbar">
                <label htmlFor="iv-from">{t('ivFrom')}</label>
                <input id="iv-from" className="input" type="time" value={draft.from} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
                <label htmlFor="iv-to">{t('ivTo')}</label>
                <input id="iv-to" className="input" type="time" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
              </div>
              <span className="hint">{t('ivWindowHint')}</span>
            </fieldset>
          </form>
        )}
      </Dialog>
      <ConfirmDialog open={asking} title={draft?.reset ? t('ivReset') : t('ivEditTitle', { type: draft?.label ?? '' })} action={draft?.reset ? t('ivReset') : t('save')}
        body={<p>{t('ivConfirmBody')}</p>} onClose={() => { setAsking(false); if (draft?.reset) setDraft({ ...draft, reset: false }); }} onConfirm={confirm} />
    </>
  );
}
