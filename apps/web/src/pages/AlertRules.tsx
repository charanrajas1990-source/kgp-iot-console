import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { DEVICE_TYPES, formatDateTime, formatNumber, getMetric, getType, type AlertRuleShape, type DeviceAdmin, type DeviceRuleDto, type TypeRuleDto } from '@kgp/shared';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { api, ApiError } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

type Rules = { types: TypeRuleDto[]; devices: DeviceRuleDto[] };
type Target = { kind: 'type'; typeKey: string; name: string; changed: boolean } | { kind: 'device'; deviceId?: string; typeKey?: string; name: string; changed: boolean };

function limitsText(typeKey: string, r: AlertRuleShape): string {
  if (!r.enabled || !r.limit) return t('ruleNone');
  const type = getType(typeKey);
  const m = type ? getMetric(type, r.limit.metric) : undefined;
  const u = m?.unit ? ` ${m.unit}` : '';
  const f = (v: number) => formatNumber(v, m?.decimals ?? 1);
  const { low, high } = r.limit;
  return low !== undefined && high !== undefined ? `${f(low)}–${f(high)}${u}` : low !== undefined ? `${f(low)}${u} or more` : high === 0 ? t('ruleMustBeZero') : `up to ${f(high!)}${u}`;
}
const metricLabel = (typeKey: string, key?: string) => (key ? getMetric(getType(typeKey)!, key)?.label ?? key : '—');

export function AlertRules() {
  const q = useLoad<Rules>('/alert-rules');
  const devicesQ = useLoad<{ devices: DeviceAdmin[] }>('/manage/devices');
  const [editing, setEditing] = useState<{ target: Target; rule: AlertRuleShape } | null>(null);
  const [flash, setFlash] = useState('');

  const open = (target: Target, rule: AlertRuleShape) => setEditing({ target, rule: structuredClone(rule) });
  const after = (r: Rules, msg: string) => { q.setData(r); setEditing(null); setFlash(msg); };

  if (q.error) return <LoadError error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Loading />;
  const typeRule = (k: string) => q.data!.types.find((x) => x.typeKey === k)!;
  const withRule = new Set(q.data.devices.map((d) => d.deviceId));
  const candidates = (devicesQ.data?.devices ?? []).filter((d) => !d.archivedAt && !withRule.has(d.id));

  return (
    <>
      <Link to="/alerts" className="back"><Icon name="back" /> {t('alertsTitle')}</Link>
      <PageHead title={t('rulesTitle')} lede={t('rulesLede')} />
      <Flash text={flash} />
      <section className="panel" aria-labelledby="rt-types">
        <div className="panel-head"><h2 id="rt-types">{t('rulesTypes')}</h2></div>
        <table className="ltable">
          <caption className="sr-only">{t('rulesTypes')}</caption>
          <thead><tr><th scope="col">{t('colType')}</th><th scope="col">{t('colRuleReading')}</th><th scope="col">{t('colLimits')}</th><th scope="col" className="n">{t('colDelay')}</th><th scope="col" className="n">{t('colQuiet')}</th><th scope="col">{t('colOffline')}</th><th scope="col">{t('colEmail')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
          <tbody>
            {q.data.types.map((r) => {
              const name = getType(r.typeKey)?.label ?? r.typeKey;
              return (
                <tr key={r.typeKey}>
                  <td className="primary-cell"><b>{name}</b><small style={{ fontFamily: 'inherit' }}>{r.changed ? t('ruleChanged', { name: r.updatedByName ?? '' }) : t('ruleDefault')}</small></td>
                  <td data-label={t('colRuleReading')}>{r.enabled && r.limit ? metricLabel(r.typeKey, r.limit.metric) : '—'}</td>
                  <td data-label={t('colLimits')}>{limitsText(r.typeKey, r)}</td>
                  <td data-label={t('colDelay')} className="n">{t('seconds', { n: r.delaySec })}</td>
                  <td data-label={t('colQuiet')} className="n">{r.cooldownMin} min</td>
                  <td data-label={t('colOffline')}>{r.offline.enabled ? t('yes') : t('no')}</td>
                  <td data-label={t('colEmail')}>{r.email || r.offline.email ? t('yes') : t('no')}</td>
                  <td className="actions"><button className="btn" onClick={() => open({ kind: 'type', typeKey: r.typeKey, name, changed: r.changed }, r)} aria-label={`${t('edit')} ${name}`}>{t('edit')}</button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>

      <section className="panel" style={{ marginTop: 16 }} aria-labelledby="rt-dev">
        <div className="panel-head">
          <div><h2 id="rt-dev">{t('rulesDevices')}</h2><p>{t('rulesDevicesLede')}</p></div>
          {candidates.length > 0 && <button className="btn" onClick={() => open({ kind: 'device', name: '', changed: false }, { enabled: true, delaySec: 0, cooldownMin: 15, email: true, offline: { enabled: true, email: true } })}><Icon name="plus" /> {t('rulesAddDevice')}</button>}
        </div>
        {q.data.devices.length === 0 ? <p className="panel-body muted">{t('rulesDevicesEmpty')}</p> : (
          <table className="ltable">
            <caption className="sr-only">{t('rulesDevices')}</caption>
            <thead><tr><th scope="col">{t('colDevice')}</th><th scope="col">{t('colRuleReading')}</th><th scope="col">{t('colLimits')}</th><th scope="col" className="n">{t('colDelay')}</th><th scope="col" className="n">{t('colQuiet')}</th><th scope="col">{t('colOffline')}</th><th scope="col"><span className="sr-only">{t('edit')}</span></th></tr></thead>
            <tbody>
              {q.data.devices.map((r) => (
                <tr key={r.deviceId}>
                  <td className="primary-cell"><Link to={`/devices/${r.deviceId}`}>{r.deviceName}</Link><small style={{ fontFamily: 'inherit' }}>{getType(r.typeKey)?.label} · {r.siteName}{r.updatedAt ? ` · ${formatDateTime(r.updatedAt)}` : ''}</small></td>
                  <td data-label={t('colRuleReading')}>{r.enabled && r.limit ? metricLabel(r.typeKey, r.limit.metric) : '—'}</td>
                  <td data-label={t('colLimits')}>{limitsText(r.typeKey, r)}</td>
                  <td data-label={t('colDelay')} className="n">{t('seconds', { n: r.delaySec })}</td>
                  <td data-label={t('colQuiet')} className="n">{r.cooldownMin} min</td>
                  <td data-label={t('colOffline')}>{r.offline.enabled ? t('yes') : t('no')}</td>
                  <td className="actions"><button className="btn" onClick={() => open({ kind: 'device', deviceId: r.deviceId, typeKey: r.typeKey, name: r.deviceName, changed: true }, r)} aria-label={`${t('edit')} ${r.deviceName}`}>{t('edit')}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {editing && (
        <RuleDialog
          target={editing.target} initial={editing.rule} candidates={candidates}
          typeDefault={(k) => typeRule(k)}
          onClose={() => setEditing(null)} onSaved={(r) => after(r, t('ruleSaved'))}
        />
      )}
    </>
  );
}

function RuleDialog({ target, initial, candidates, typeDefault, onClose, onSaved }: {
  target: Target; initial: AlertRuleShape; candidates: DeviceAdmin[]; typeDefault: (k: string) => TypeRuleDto;
  onClose: () => void; onSaved: (r: Rules) => void;
}) {
  const [deviceId, setDeviceId] = useState(target.kind === 'device' ? target.deviceId ?? '' : '');
  const typeKey = target.kind === 'type' ? target.typeKey : target.typeKey ?? candidates.find((d) => d.id === deviceId)?.typeKey ?? '';
  const type = typeKey ? DEVICE_TYPES[typeKey] : undefined;
  const numeric = type?.metrics.filter((m) => m.kind === 'number') ?? [];
  const start = initial.limit ?? (typeKey ? typeDefault(typeKey).limit : undefined);
  const [enabled, setEnabled] = useState(initial.enabled);
  const [metric, setMetric] = useState(start?.metric ?? numeric[0]?.key ?? '');
  const [low, setLow] = useState(start?.low !== undefined ? String(start.low) : '');
  const [high, setHigh] = useState(start?.high !== undefined ? String(start.high) : '');
  const [delay, setDelay] = useState(String(initial.delaySec));
  const [quiet, setQuiet] = useState(String(initial.cooldownMin));
  const [email, setEmail] = useState(initial.email);
  const [offline, setOffline] = useState(initial.offline.enabled);
  const [offlineEmail, setOfflineEmail] = useState(initial.offline.email);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  // When picking a device, start from its type's current rule.
  const pickDevice = (id: string) => {
    setDeviceId(id);
    const k = candidates.find((d) => d.id === id)?.typeKey;
    if (!k) return;
    const r = typeDefault(k);
    setEnabled(r.enabled); setMetric(r.limit?.metric ?? DEVICE_TYPES[k]?.metrics.find((m) => m.kind === 'number')?.key ?? '');
    setLow(r.limit?.low !== undefined ? String(r.limit.low) : ''); setHigh(r.limit?.high !== undefined ? String(r.limit.high) : '');
    setDelay(String(r.delaySec)); setQuiet(String(r.cooldownMin)); setEmail(r.email); setOffline(r.offline.enabled); setOfflineEmail(r.offline.email);
  };

  const path = target.kind === 'type' ? `/alert-rules/types/${target.typeKey}` : `/alert-rules/devices/${deviceId}`;
  const num = (s: string) => (s.trim() === '' ? undefined : Number(s));

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (target.kind === 'device' && !deviceId) { setErrors(['Choose a device.']); return; }
    setBusy(true); setErrors([]);
    const lo = num(low); const hi = num(high);
    const body: AlertRuleShape = {
      enabled, delaySec: Number(delay), cooldownMin: Number(quiet), email, offline: { enabled: offline, email: offlineEmail },
      ...(enabled || lo !== undefined || hi !== undefined ? { limit: { metric, ...(lo !== undefined ? { low: lo } : {}), ...(hi !== undefined ? { high: hi } : {}) } } : {}),
    };
    try { onSaved(await api<Rules>('PUT', path, body)); } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); } finally { setBusy(false); }
  };
  const reset = async () => {
    setBusy(true);
    try { onSaved(await api<Rules>('DELETE', path)); } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); } finally { setBusy(false); }
  };

  const m = numeric.find((x) => x.key === metric);
  return (
    <Dialog open title={t('ruleEditTitle', { name: target.name || t('rulesAddDevice') })} onClose={onClose}
      footer={<>
        {target.changed && <button type="button" className="btn btn-quiet" style={{ marginRight: 'auto' }} onClick={() => void reset()} disabled={busy}>{target.kind === 'type' ? t('ruleReset') : t('ruleRemoveDevice')}</button>}
        <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        <button type="submit" form="rule-form" className="btn btn-primary" disabled={busy}>{busy ? t('saving') : t('save')}</button>
      </>}>
      <form id="rule-form" className="form" onSubmit={save} noValidate>
        <FormErrors errors={errors} />
        {target.kind === 'device' && !target.deviceId && (
          <div className="field">
            <label htmlFor="r-dev">{t('ruleDevicePick')}</label>
            <select id="r-dev" className="select" value={deviceId} onChange={(e) => pickDevice(e.target.value)} autoFocus>
              <option value="">{t('ruleChooseDevice')}</option>
              {candidates.map((d) => <option key={d.id} value={d.id}>{d.name} ({getType(d.typeKey)?.label})</option>)}
            </select>
          </div>
        )}
        {type && (
          <>
            <label className="check"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> {t('ruleReadingAlerts')}</label>
            {enabled && (
              <div className="form-grid">
                <div className="field span-2">
                  <label htmlFor="r-metric">{t('ruleMetric')}</label>
                  <select id="r-metric" className="select" value={metric} onChange={(e) => setMetric(e.target.value)}>
                    {numeric.map((x) => <option key={x.key} value={x.key}>{x.label}{x.unit ? ` (${x.unit})` : ''}</option>)}
                  </select>
                </div>
                <div className="field"><label htmlFor="r-low">{t('ruleLow')}{m?.unit ? ` (${m.unit})` : ''}</label><input id="r-low" className="input num" type="number" inputMode="decimal" step="any" value={low} onChange={(e) => setLow(e.target.value)} aria-describedby="r-lim-h" /></div>
                <div className="field"><label htmlFor="r-high">{t('ruleHigh')}{m?.unit ? ` (${m.unit})` : ''}</label><input id="r-high" className="input num" type="number" inputMode="decimal" step="any" value={high} onChange={(e) => setHigh(e.target.value)} aria-describedby="r-lim-h" /></div>
                <span className="hint span-2" id="r-lim-h">{t('ruleLimitHint')}</span>
                <div className="field"><label htmlFor="r-delay">{t('ruleDelay')}</label><input id="r-delay" className="input num" type="number" inputMode="numeric" min={0} max={3600} value={delay} onChange={(e) => setDelay(e.target.value)} aria-describedby="r-delay-h" /><span className="hint" id="r-delay-h">{t('ruleDelayHint')}</span></div>
                <div className="field"><label htmlFor="r-quiet">{t('ruleQuiet')}</label><input id="r-quiet" className="input num" type="number" inputMode="numeric" min={0} max={1440} value={quiet} onChange={(e) => setQuiet(e.target.value)} aria-describedby="r-quiet-h" /><span className="hint" id="r-quiet-h">{t('ruleQuietHint')}</span></div>
                <label className="check span-2"><input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} /> {t('ruleEmail')}</label>
              </div>
            )}
            <label className="check"><input type="checkbox" checked={offline} onChange={(e) => setOffline(e.target.checked)} /> {t('ruleOffline')}</label>
            {offline && <label className="check" style={{ marginLeft: 28 }}><input type="checkbox" checked={offlineEmail} onChange={(e) => setOfflineEmail(e.target.checked)} /> {t('ruleOfflineEmail')}</label>}
          </>
        )}
      </form>
    </Dialog>
  );
}
