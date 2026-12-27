import { useEffect, useState, type FormEvent } from 'react';
import type { ApprovalDto, RebootManyResult } from '@kgp/shared';
import { api, ApiError } from '../lib/api.ts';
import { useOffline } from '../lib/offline.ts';
import { useApprovalSent } from '../lib/approvals.ts';
import { t } from '../lib/strings.ts';
import { Dialog, FormErrors } from './Dialog.tsx';

/** "Reboot devices…": the person types the number of devices; the server reboots them in groups. */
export function RebootMany({ sites }: { sites: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const [done, setDone] = useState('');
  const { offline } = useOffline();
  return (
    <>
      <button type="button" className="btn" onClick={() => { setDone(''); setOpen(true); }} disabled={offline}>{t('rebootManyButton')}</button>
      <span role="status" aria-live="polite">{done && <span className="ok-box" style={{ display: 'block', marginTop: 8 }}>{done}</span>}</span>
      {open && <RebootDialog sites={sites} onClose={() => setOpen(false)} onDone={(r) => { setOpen(false); setDone(t('rebootManyStarted', { n: r.requested, b: r.batches })); }} />}
    </>
  );
}

function RebootDialog({ sites, onClose, onDone }: { sites: { id: string; name: string }[]; onClose: () => void; onDone: (r: RebootManyResult) => void }) {
  const [site, setSite] = useState('');
  const [count, setCount] = useState<number | null>(null);
  const sent = useApprovalSent();
  const [typed, setTyped] = useState('');
  const [reason, setReason] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setCount(null); setTyped('');
    api<{ count: number }>('GET', `/commands/reboot-candidates${site ? `?site=${encodeURIComponent(site)}` : ''}`)
      .then((r) => setCount(r.count)).catch((e: unknown) => setErrors(e instanceof ApiError ? e.all : [t('loadFailed')]));
  }, [site]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (count === null) return;
    const problems: string[] = [];
    if (typed.trim() !== String(count)) problems.push(t('rebootManyType', { n: count }) + '.');
    if (reason.trim().length < 3) problems.push('Write a short reason (at least 3 characters).');
    if (!password) problems.push('Enter your password.');
    if (problems.length) { setErrors(problems); return; }
    setBusy(true); setErrors([]);
    try {
      const r = await api<RebootManyResult & { approval?: ApprovalDto }>('POST', '/commands/reboot', { ...(site ? { siteId: site } : {}), confirmCount: Number(typed), reason, password });
      if (!sent(r)) onDone(r);
    } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); setPassword(''); } finally { setBusy(false); }
  };

  const none = count === 0;
  return (
    <Dialog open role="alertdialog" title={t('rebootManyTitle')} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
        {!none && <button type="submit" form="rb-form" className="btn btn-primary" disabled={busy || count === null}>{t('rebootManySend', { n: count ?? '…' })}</button>}</>}>
      <form id="rb-form" className="form" onSubmit={submit} noValidate>
        <FormErrors errors={errors} />
        <p style={{ margin: 0 }}>{t('rebootManyLede')}</p>
        {sites.length > 1 && (
          <div className="field">
            <label htmlFor="rb-site">{t('rebootManySite')}</label>
            <select id="rb-site" className="select" value={site} onChange={(e) => setSite(e.target.value)}>
              <option value="">{t('rebootManyAllSites')}</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
        {count === null ? <p className="muted">{t('loading')}</p> : none ? <div className="info-box">{t('rebootManyNone')}</div> : (
          <>
            <div className="warn-box"><b>{t('rebootManyCount', { n: count })}</b></div>
            <div className="field">
              <label htmlFor="rb-n">{t('rebootManyType', { n: count })}</label>
              <input id="rb-n" className="input num" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ maxWidth: 160 }} />
            </div>
            <div className="field">
              <label htmlFor="rb-reason">{t('sendReason')}</label>
              <textarea id="rb-reason" className="input" rows={2} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby="rb-reason-h" />
              <span className="hint" id="rb-reason-h">{t('sendReasonHint')}</span>
            </div>
            <div className="field">
              <label htmlFor="rb-pw">{t('sendPassword')}</label>
              <input id="rb-pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}
