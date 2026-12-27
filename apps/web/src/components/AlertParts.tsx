import { useState, type FormEvent } from 'react';
import { formatDateTime, formatNumber, getMetric, getType, type AlertDto, type EmailStatus } from '@kgp/shared';
import { api, ApiError } from '../lib/api.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { Dialog, FormErrors } from './Dialog.tsx';
import { StateSymbol } from './Icon.tsx';

const EMAIL: Record<EmailStatus, StringKey> = {
  sent: 'emailSent', failed: 'emailFailed', off: 'emailOff', no_recipients: 'emailNoRecipients', not_configured: 'emailNotConfigured',
};
export const emailWord = (s: EmailStatus) => t(EMAIL[s]);

const fmt = (a: AlertDto, v: number | undefined) => {
  const type = getType(a.typeKey);
  const m = type && a.metric ? getMetric(type, a.metric) : undefined;
  return v === undefined ? '?' : `${formatNumber(v, m?.decimals ?? 1)}${m?.unit ? ` ${m.unit}` : ''}`;
};

/** "Water Level low: 12 % (limit 20 % or more)", or "Stopped reporting". */
export function problemText(a: AlertDto): string {
  if (a.kind === 'offline') return t('alertOffline');
  if (a.kind === 'rule' || a.kind === 'command' || a.kind === 'update') return a.message ?? t(a.kind === 'update' ? 'alertUpdateShort' : 'alertCommandShort');
  const type = getType(a.typeKey);
  const label = (type && a.metric ? getMetric(type, a.metric)?.label : undefined) ?? a.metric ?? '';
  return t(a.direction === 'low' ? 'alertLow' : 'alertHigh', { metric: label, value: fmt(a, a.value), limit: fmt(a, a.limit) });
}

export function latestText(a: AlertDto): string | null {
  return a.kind === 'limit' && !a.resolvedAt && a.lastValue !== undefined && a.lastValue !== a.value ? t('alertNow', { value: fmt(a, a.lastValue) }) : null;
}

/**
 * Alert state is device state, so it uses the state colours, always with an icon and a word.
 * Active fire/smoke/gas: fault (red). Other active: attention (amber). Ended: neutral.
 */
export function AlertStateTag({ a }: { a: AlertDto }) {
  if (a.resolvedAt) return <span className="mark mark-half">{t('alertEnded', { time: formatDateTime(a.resolvedAt) })}</span>;
  const tone = a.lifeSafety || a.kind === 'offline' ? 'fault' : 'attention';
  return <span className={`state state-${tone}`}><StateSymbol tone={tone} /> {t('alertActive')}</span>;
}

export function AckDialog({ alert, onClose, onDone }: { alert: AlertDto; onClose: () => void; onDone: (a: AlertDto) => void }) {
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (note.trim().length < 3) { setErrors(['Write a short note about what was done or checked (at least 3 characters).']); return; }
    setBusy(true); setErrors([]);
    try {
      const r = await api<{ alert: AlertDto }>('POST', `/alerts/${alert.id}/ack`, { note });
      onDone(r.alert);
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally { setBusy(false); }
  };
  return (
    <Dialog open title={t('alertAckTitle', { name: alert.deviceName })} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>{t('cancel')}</button><button className="btn btn-primary" type="submit" form="ack-form" disabled={busy}>{busy ? t('saving') : t('alertAckButton')}</button></>}>
      <form id="ack-form" className="form" onSubmit={submit} noValidate>
        <FormErrors errors={errors} />
        <p style={{ margin: 0 }}><b>{problemText(alert)}</b> · {alert.siteName} · {formatDateTime(alert.openedAt)}</p>
        <div className="field">
          <label htmlFor="ack-note">{t('alertAckNote')}</label>
          <textarea id="ack-note" className="input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby="ack-note-h" autoFocus />
          <span className="hint" id="ack-note-h">{t('alertAckNoteHint')}</span>
        </div>
        {!alert.resolvedAt && <p className="hint muted" style={{ margin: 0 }}>{t('alertStillActiveNote')}</p>}
      </form>
    </Dialog>
  );
}
