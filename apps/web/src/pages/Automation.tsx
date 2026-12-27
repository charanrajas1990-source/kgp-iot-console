import { useState, type FormEvent } from 'react';
import { formatDateTime, ROLES, secondsText, type AutoRuleDto, type AutoRuleShape, type Confirmation, type Role, type RuleRunDto } from '@kgp/shared';
import { ConfirmDialog } from '../components/ConfirmDialog.tsx';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { api, ApiError } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';
import type { AutomationOptions } from './Schedules.tsx';

type Draft = AutoRuleShape & { id?: string; valueText: string };
const OPS: { op: AutoRuleShape['op']; label: string }[] = [
  { op: '<', label: t('opBelow') }, { op: '<=', label: t('opAtMost') }, { op: '>', label: t('opAbove') }, { op: '>=', label: t('opAtLeast') }, { op: '=', label: t('opEqual') }, { op: '!=', label: t('opNotEqual') },
];

function blank(opts: AutomationOptions): Draft {
  const d = opts.devices[0];
  const type = opts.types.find((x) => x.key === d?.typeKey);
  return {
    name: '', enabled: true, deviceId: d?.id ?? '', metric: type?.metrics[0]?.key ?? '', op: '>', value: 0, valueText: '', forSec: 0, cooldownSec: 300,
    action: { kind: 'alert', roles: ['Admin'], message: '' },
  };
}

function RuleForm({ draft, set, opts }: { draft: Draft; set: (p: Partial<Draft>) => void; opts: AutomationOptions }) {
  const watched = opts.devices.find((d) => d.id === draft.deviceId);
  const metrics = opts.types.find((x) => x.key === watched?.typeKey)?.metrics ?? [];
  const metric = metrics.find((m) => m.key === draft.metric);
  const switchable = opts.devices.filter((d) => d.controllable);
  const a = draft.action;
  return (
    <div className="form">
      <div className="field">
        <label htmlFor="ar-name">{t('autoRuleName')}</label>
        <input id="ar-name" className="input" value={draft.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
      </div>
      <fieldset className="field">
        <legend>{t('autoRuleWhen')}</legend>
        <div className="toolbar">
          <div className="field"><label htmlFor="ar-dev">{t('autoRuleWatch')}</label>
            <select id="ar-dev" className="select" value={draft.deviceId} onChange={(e) => {
              const dev = opts.devices.find((d) => d.id === e.target.value);
              set({ deviceId: e.target.value, metric: opts.types.find((x) => x.key === dev?.typeKey)?.metrics[0]?.key ?? '' });
            }}>{opts.devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></div>
          <div className="field"><label htmlFor="ar-metric">{t('autoRuleReading')}</label>
            <select id="ar-metric" className="select" value={draft.metric} onChange={(e) => set({ metric: e.target.value })}>
              {metrics.map((m) => <option key={m.key} value={m.key}>{m.label}{m.unit ? ` (${m.unit})` : ''}</option>)}
            </select></div>
          <div className="field"><label htmlFor="ar-op">{t('autoRuleIs')}</label>
            <select id="ar-op" className="select" value={draft.op} onChange={(e) => set({ op: e.target.value as AutoRuleShape['op'] })}>
              {OPS.filter((o) => !metric?.text || o.op === '=' || o.op === '!=').map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
            </select></div>
          <div className="field"><label htmlFor="ar-val">{t('autoRuleValue')}</label>
            <input id="ar-val" className="input" inputMode={metric?.text ? 'text' : 'decimal'} style={{ width: 120 }} value={draft.valueText} onChange={(e) => set({ valueText: e.target.value })} /></div>
          <div className="field"><label htmlFor="ar-for">{t('autoRuleFor')}</label>
            <input id="ar-for" className="input" type="number" min={0} max={86400} style={{ width: 120 }} value={draft.forSec} onChange={(e) => set({ forSec: Math.trunc(Number(e.target.value) || 0) })} aria-describedby="ar-for-h" /></div>
        </div>
        <span className="hint" id="ar-for-h">{t('autoRuleForHint')}</span>
      </fieldset>
      <fieldset className="field">
        <legend>{t('autoRuleThen')}</legend>
        <div className="toolbar">
          <label className="check"><input type="radio" name="ar-kind" checked={a.kind === 'command'} disabled={!switchable.length}
            onChange={() => set({ action: { kind: 'command', deviceId: switchable[0]?.id ?? '', command: 'off' } })} /> {t('autoRuleSwitch')}</label>
          <label className="check"><input type="radio" name="ar-kind" checked={a.kind === 'alert'} onChange={() => set({ action: { kind: 'alert', roles: ['Admin'], message: '' } })} /> {t('autoRuleAlert')}</label>
        </div>
        {a.kind === 'command' ? (
          <div className="toolbar">
            <div className="field"><label htmlFor="ar-tdev">{t('autoRuleSwitchDevice')}</label>
              <select id="ar-tdev" className="select" value={a.deviceId} onChange={(e) => set({ action: { ...a, deviceId: e.target.value } })}>
                {switchable.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select></div>
            <div className="field"><label htmlFor="ar-cmd">{t('autoRuleSwitchTo')}</label>
              <select id="ar-cmd" className="select" value={a.command} onChange={(e) => set({ action: { ...a, command: e.target.value as 'on' | 'off' } })}>
                <option value="on">ON</option><option value="off">OFF</option>
              </select></div>
            <div className="field"><label htmlFor="ar-undo">{t('autoRuleUndo')}</label>
              <input id="ar-undo" className="input" type="number" min={1} max={1440} style={{ width: 120 }} value={a.undoAfterMin ?? ''} placeholder={t('autoRuleUndoNone')}
                onChange={(e) => { const { undoAfterMin: _u, ...rest } = a; set({ action: e.target.value ? { ...rest, undoAfterMin: Math.trunc(Number(e.target.value)) } : rest }); }} /></div>
          </div>
        ) : (
          <>
            <div className="toolbar" role="group" aria-label={t('autoRuleAlertWho')}>
              <span style={{ alignSelf: 'center' }}>{t('autoRuleAlertWho')}:</span>
              {ROLES.map((r) => (
                <label key={r} className="check"><input type="checkbox" checked={a.roles.includes(r)}
                  onChange={(e) => set({ action: { ...a, roles: e.target.checked ? [...a.roles, r] : a.roles.filter((x: Role) => x !== r) } })} /> {r}</label>
              ))}
            </div>
            <div className="field"><label htmlFor="ar-msg">{t('autoRuleAlertText')}</label>
              <input id="ar-msg" className="input" maxLength={200} value={a.message} onChange={(e) => set({ action: { ...a, message: e.target.value } })} /></div>
          </>
        )}
        <span className="hint">{t('autoRuleAutoOnly')}</span>
      </fieldset>
      <div className="field"><label htmlFor="ar-cool">{t('autoRuleCooldown')}</label>
        <input id="ar-cool" className="input" type="number" min={1} max={1440} style={{ width: 120 }} value={Math.round(draft.cooldownSec / 60)}
          onChange={(e) => set({ cooldownSec: Math.trunc(Number(e.target.value) || 0) * 60 })} aria-describedby="ar-cool-h" />
        <span className="hint" id="ar-cool-h">{t('autoRuleCooldownHint')}</span></div>
      <label className="check"><input type="checkbox" checked={draft.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> {t('autoRuleOn')}</label>
    </div>
  );
}

function Runs({ rule, onClose }: { rule: AutoRuleDto | null; onClose: () => void }) {
  const { data, error, reload } = useLoad<{ runs: RuleRunDto[] }>(rule ? `/automation/rules/${rule.id}/runs` : null);
  return (
    <Dialog open={rule !== null} title={rule ? t('autoRuleRunsTitle', { name: rule.name }) : ''} onClose={onClose} footer={<button className="btn" onClick={onClose}>{t('close')}</button>}>
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.runs.length === 0 ? <p>{t('autoRuleNoRuns')}</p> : (
        <table className="ltable">
          <caption className="sr-only">{t('autoRuleRuns')}</caption>
          <thead><tr><th scope="col">{t('colWhen')}</th><th scope="col">{t('autoRuleReadingCol')}</th><th scope="col">{t('colResult')}</th></tr></thead>
          <tbody>{data.runs.map((r) => (
            <tr key={r.at + r.detail}>
              <td className="primary-cell">{formatDateTime(r.at)}</td>
              <td data-label={t('autoRuleReadingCol')}>{String(r.value) || '—'}</td>
              <td data-label={t('colResult')}><b>{r.result === 'ok' ? t('autoRuleRunOk') : r.result === 'skipped' ? t('autoRuleRunSkipped') : t('autoRuleRunFailed')}</b> {r.detail}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Dialog>
  );
}

export function Automation() {
  const { data, error, reload } = useLoad<{ rules: AutoRuleDto[]; mayEdit: boolean }>('/automation/rules');
  const { data: opts } = useLoad<AutomationOptions>('/automation/options');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [asking, setAsking] = useState<'save' | AutoRuleDto | null>(null);
  const [runs, setRuns] = useState<AutoRuleDto | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [flash, setFlash] = useState('');

  const body = (d: Draft): AutoRuleShape => {
    const metric = opts?.types.find((x) => x.key === opts.devices.find((v) => v.id === d.deviceId)?.typeKey)?.metrics.find((m) => m.key === d.metric);
    const { id: _i, valueText, ...rest } = d;
    return { ...rest, value: metric?.text ? valueText.trim() : Number(valueText) };
  };
  const check = (e: FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const missing: string[] = [];
    if (draft.name.trim().length < 2) missing.push(t('autoRuleNameMissing'));
    if (!draft.valueText.trim()) missing.push(t('autoRuleValueMissing'));
    setErrors(missing);
    if (!missing.length) setAsking('save');
  };
  const confirm = async (c: Confirmation) => {
    if (asking === 'save' && draft) {
      try {
        await api(draft.id ? 'PUT' : 'POST', draft.id ? `/automation/rules/${draft.id}` : '/automation/rules', { ...body(draft), confirm: c });
      } catch (err) {
        if (err instanceof ApiError && err.status === 400) { setErrors(err.all); setAsking(null); return; }
        throw err;
      }
      setFlash(t('autoRuleSavedOk', { name: draft.name.trim() }));
      setDraft(null);
    } else if (asking && asking !== 'save') {
      await api('POST', `/automation/rules/${asking.id}/delete`, { confirm: c });
      setFlash(t('autoRuleDeletedOk', { name: asking.name }));
    }
    setAsking(null);
    reload();
  };

  return (
    <>
      <PageHead title={t('autoTitle')} lede={t('autoLede')}
        actions={data?.mayEdit && opts && opts.devices.length > 0 ? <button className="btn btn-primary" onClick={() => { setErrors([]); setDraft(blank(opts)); }}><Icon name="plus" /> {t('autoRuleAdd')}</button> : undefined} />
      <Flash text={flash} />
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.rules.length === 0 ? (
        <div className="panel empty"><h3>{t('autoRuleNoneYet')}</h3><p>{t('autoRuleNoneHint')}</p></div>
      ) : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('autoTitle')}</caption>
            <thead><tr><th scope="col">{t('autoRuleName')}</th><th scope="col">{t('autoRuleWhen')}</th><th scope="col">{t('autoRuleThen')}</th><th scope="col">{t('autoRuleLastRun')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {data.rules.map((r) => (
                <tr key={r.id}>
                  <td className="primary-cell"><b>{r.name}</b>{!r.enabled && <> <span className="mark mark-half">{t('autoRuleIsOff')}</span></>}</td>
                  <td data-label={t('autoRuleWhen')}>{r.deviceName}: {r.conditionText}</td>
                  <td data-label={t('autoRuleThen')}><span>{r.actionText}<br /><span className="muted">{t('autoRuleWaitText', { time: secondsText(r.cooldownSec) })}</span></span></td>
                  <td data-label={t('autoRuleLastRun')}>{r.lastRunAt ? formatDateTime(r.lastRunAt) : t('autoRuleNever')}</td>
                  <td className="actions">
                    <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                      <button className="btn" onClick={() => setRuns(r)} aria-label={`${t('autoRuleRuns')}: ${r.name}`}>{t('autoRuleRuns')}</button>
                      {data.mayEdit && opts && <>
                        <button className="btn" onClick={() => { setErrors([]); setDraft({ id: r.id, name: r.name, enabled: r.enabled, deviceId: r.deviceId, metric: r.metric, op: r.op, value: r.value, valueText: String(r.value), forSec: r.forSec, cooldownSec: r.cooldownSec, action: r.action }); }} aria-label={`${t('edit')}: ${r.name}`}>{t('edit')}</button>
                        <button className="btn btn-danger" onClick={() => setAsking(r)} aria-label={`${t('deleteWord')}: ${r.name}`}>{t('deleteWord')}</button>
                      </>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <Dialog open={draft !== null && asking === null} title={draft?.id ? t('autoRuleEdit') : t('autoRuleAdd')} onClose={() => setDraft(null)}
        footer={<><button className="btn" type="button" onClick={() => setDraft(null)}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="rule-form">{t('autoRuleSave')}</button></>}>
        <form id="rule-form" onSubmit={check} noValidate>
          <FormErrors errors={errors} />
          {draft && opts && <RuleForm draft={draft} set={(p) => setDraft({ ...draft, ...p })} opts={opts} />}
        </form>
      </Dialog>
      <ConfirmDialog open={asking !== null} title={asking === 'save' ? t('autoRuleSave') : t('deleteWord')} action={asking === 'save' ? t('autoRuleSave') : t('deleteWord')} danger={asking !== 'save'}
        body={<p>{asking === 'save' ? t('autoRuleConfirmBody') : t('autoRuleDeleteBody')}</p>} onClose={() => setAsking(null)} onConfirm={confirm} />
      <Runs rule={runs} onClose={() => setRuns(null)} />
    </>
  );
}
