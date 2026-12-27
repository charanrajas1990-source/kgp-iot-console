import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { Confirmation } from '@kgp/shared';
import { ApiError } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { Dialog, FormErrors } from './Dialog.tsx';

/**
 * Asks for the password and a reason before a change that matters (scope 1.2, 1.6–1.8). The
 * server checks both; this only collects them. `onConfirm` throws to show the server's answer.
 */
export function ConfirmDialog({ open, title, body, action, danger, onClose, onConfirm }: {
  open: boolean; title: string; body?: ReactNode; action: string; danger?: boolean;
  onClose: () => void; onConfirm: (c: Confirmation) => Promise<void>;
}) {
  const [password, setPassword] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setPassword(''); setReason(''); setErrors([]); } }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const missing: string[] = [];
    if (reason.trim().length < 3) missing.push(t('confirmReasonMissing'));
    if (!password) missing.push(t('confirmPasswordMissing'));
    if (missing.length) { setErrors(missing); return; }
    setBusy(true); setErrors([]);
    try { await onConfirm({ password, reason: reason.trim() }); } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); setPassword(''); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} title={title} onClose={onClose} role="alertdialog"
      footer={<><button className="btn" type="button" onClick={onClose}>{t('cancel')}</button><button className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} type="submit" form="confirm-form" disabled={busy}>{busy ? t('confirmWorking') : action}</button></>}>
      <form id="confirm-form" className="form" onSubmit={submit} noValidate>
        {body}
        <FormErrors errors={errors} />
        <div className="field">
          <label htmlFor="cf-reason">{t('sendReason')}</label>
          <input id="cf-reason" className="input" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} aria-describedby="cf-reason-h" autoComplete="off" />
          <span className="hint" id="cf-reason-h">{t('confirmReasonHint')}</span>
        </div>
        <div className="field">
          <label htmlFor="cf-pw">{t('confirmYourPassword')}</label>
          <input id="cf-pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
      </form>
    </Dialog>
  );
}
