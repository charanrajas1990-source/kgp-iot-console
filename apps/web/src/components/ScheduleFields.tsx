import { WEEKDAYS, type Period, type TimeSpec } from '@kgp/shared';
import { t } from '../lib/strings.ts';

export const todayIst = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

export function TimeField({ id, label, value, onChange }: { id: string; label: string; value: TimeSpec; onChange: (v: TimeSpec) => void }) {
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

export function DaysField({ value, onChange }: { value: number[]; onChange: (d: number[]) => void }) {
  return (
    <fieldset className="field">
      <legend>{t('schedDays')}</legend>
      <div className="toolbar">
        {WEEKDAYS.map((d, i) => (
          <label key={d} className="check">
            <input type="checkbox" checked={value.includes(i)} onChange={(e) => onChange(e.target.checked ? [...value, i].sort() : value.filter((x) => x !== i))} /> {d}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Always, or from one date to another. */
export function PeriodField({ id, value, onChange }: { id: string; value: Period; onChange: (p: Period) => void }) {
  const limited = value.from !== undefined || value.until !== undefined;
  return (
    <fieldset className="field">
      <legend>{t('schedPeriod')}</legend>
      <div className="toolbar">
        <label className="check"><input type="radio" name={`${id}-p`} checked={!limited} onChange={() => onChange({})} /> {t('schedAlways')}</label>
        <label className="check"><input type="radio" name={`${id}-p`} checked={limited} onChange={() => onChange({ from: todayIst(), until: todayIst() })} /> {t('schedLimited')}</label>
      </div>
      {limited && (
        <div className="period-row">
          <div className="field"><label htmlFor={`${id}-f`}>{t('schedFrom')}</label><input id={`${id}-f`} className="input" type="date" value={value.from ?? ''} onChange={(e) => onChange({ ...value, from: e.target.value })} /></div>
          <div className="field"><label htmlFor={`${id}-u`}>{t('schedUntil')}</label><input id={`${id}-u`} className="input" type="date" min={value.from || undefined} value={value.until ?? ''} onChange={(e) => onChange({ ...value, until: e.target.value })} /></div>
        </div>
      )}
    </fieldset>
  );
}
/** Empty dates are not sent. */
export const periodOf = (p: Period): Period => ({ ...(p.from ? { from: p.from } : {}), ...(p.until ? { until: p.until } : {}) });
