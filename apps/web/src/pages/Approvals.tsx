import { useState, type FormEvent } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { formatDateTime, type ApprovalDto, type ApprovalStatus } from '@kgp/shared';
import { Dialog, FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { api, ApiError } from '../lib/api.ts';
import { noticesChanged } from '../lib/notices.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { Flash, LoadError, Loading, PageHead } from './manage/common.tsx';

const TABS: ApprovalStatus[] = ['pending', 'approved', 'rejected', 'expired'];
const word = (s: ApprovalStatus) => t(`appr_${s}` as StringKey);

/** Scope 8: requests waiting, and what was decided. */
export function Approvals() {
  const [params, setParams] = useSearchParams();
  const status = TABS.find((x) => x === params.get('status')) ?? 'pending';
  const { data, error, reload } = useLoad<{ approvals: ApprovalDto[] }>(`/approvals?status=${status}`);
  return (
    <>
      <PageHead title={t('navApprovals')} lede={t('apprLede')} />
      <div className="seg" role="group" aria-label={t('apprShow')} style={{ marginBottom: 16 }}>
        {TABS.map((s) => <button key={s} type="button" aria-pressed={s === status} onClick={() => setParams({ status: s }, { replace: true })}>{word(s)}</button>)}
      </div>
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.approvals.length === 0 ? (
        <div className="panel empty"><h3>{t(status === 'pending' ? 'apprNonePending' : 'apprNone')}</h3><p>{t('apprNoneText')}</p></div>
      ) : (
        <div className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('navApprovals')}: {word(status)}</caption>
            <thead><tr><th scope="col">{t('apprWhat')}</th><th scope="col">{t('apprAskedBy')}</th><th scope="col">{t('colReason')}</th><th scope="col">{t(status === 'pending' ? 'apprExpires' : 'apprDecision')}</th></tr></thead>
            <tbody>{data.approvals.map((a) => (
              <tr key={a.id}>
                <td className="primary-cell"><Link to={`/approvals/${a.id}`}>{a.title}</Link><small>{a.kindLabel}{a.mayDecide ? ` · ${t('apprYourTurn')}` : ''}</small></td>
                <td data-label={t('apprAskedBy')}>{a.requestedByName}<small className="muted" style={{ display: 'block' }}>{formatDateTime(a.requestedAt)}</small></td>
                <td data-label={t('colReason')}>{a.reason}</td>
                <td data-label={t(status === 'pending' ? 'apprExpires' : 'apprDecision')}>{status === 'pending' ? formatDateTime(a.expiresAt) : <>{a.decidedByName ?? '—'}<small className="muted" style={{ display: 'block' }}>{a.decidedAt && formatDateTime(a.decidedAt)}</small></>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** One request with everything the approver needs before deciding (APR-04). */
export function ApprovalDetail() {
  const { id } = useParams();
  const flash = (useLocation().state as { flash?: string } | null)?.flash;
  const { data, error, reload, setData } = useLoad<{ approval: ApprovalDto }>(`/approvals/${id}`);
  const [ask, setAsk] = useState<'approve' | 'reject' | null>(null);
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  if (error && !data) return <LoadError error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const a = data.approval;
  const open = (w: 'approve' | 'reject') => { setText(''); setErrors([]); setAsk(w); };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (ask === 'approve' ? !text : text.trim().length < 3) { setErrors([t(ask === 'approve' ? 'confirmPasswordMissing' : 'confirmReasonMissing')]); return; }
    setBusy(true); setErrors([]);
    try {
      setData(await api<{ approval: ApprovalDto }>('POST', `/approvals/${a.id}/${ask}`, ask === 'approve' ? { password: text } : { reason: text.trim() }));
      setAsk(null); noticesChanged();
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
      if (ask === 'approve') setText('');
      if (err instanceof ApiError && err.status === 409) reload();
    } finally { setBusy(false); }
  };
  const link = a.outcome === 'done' && (a.kind === 'user.create' || a.kind === 'user.role' ? ['/manage/users', t('navUsers')] : a.kind === 'ota.push' ? [`/updates/${a.outcomeId}`, t('apprOpenUpdate')] : a.kind === 'device.add' ? [`/devices/${a.outcomeId}#connect`, t('apprOpenDevice')] : a.kind === 'bulk.schedule' ? ['/schedules', t('navSchedules')] : ['/manage/devices', t('navDevices')]);
  return (
    <>
      <Link to="/approvals" className="back"><Icon name="back" /> {t('navApprovals')}</Link>
      <PageHead title={a.title} lede={a.kindLabel} />
      <Flash text={a.status === 'pending' ? flash : undefined} />
      <div role="status" aria-live="polite">
        {a.status === 'pending' ? <div className="info-box" style={{ marginBottom: 16 }}><b>{word('pending')}.</b> {t('apprUntil', { time: formatDateTime(a.expiresAt) })} {a.whyNot ?? ''}</div> : (
          <div className={a.status === 'approved' && a.outcome !== 'failed' ? 'ok-box' : a.status === 'approved' ? 'error-box' : 'warn-box'} style={{ marginBottom: 16 }}>
            <b>{word(a.status)}{a.decidedByName ? ` ${t('apprBy', { name: a.decidedByName })}` : ''}{a.decidedAt ? `, ${formatDateTime(a.decidedAt)}` : ''}.</b>{' '}
            {a.status === 'approved' ? `${a.outcome === 'failed' ? `${t('apprFailed')} ` : ''}${a.outcomeText ?? ''}` : a.status === 'rejected' ? a.decisionNote : t('apprExpiredText')}
          </div>
        )}
      </div>
      <section className="panel" aria-labelledby="ap-d">
        <div className="panel-head"><h2 id="ap-d">{t('apprDetails')}</h2></div>
        <div className="panel-body"><dl className="facts">
          {a.details.map((d) => <div key={d.label} style={{ display: 'contents' }}><dt>{d.label}</dt><dd>{d.value}</dd></div>)}
          <dt>{t('colReason')}</dt><dd>{a.reason}</dd>
          <dt>{t('apprAskedBy')}</dt><dd>{a.requestedByName}, {formatDateTime(a.requestedAt)}</dd>
        </dl></div>
      </section>
      <div className="toolbar" style={{ marginTop: 16 }}>
        {a.mayDecide && <><button className="btn btn-primary" onClick={() => open('approve')}>{t('apprApprove')}</button><button className="btn btn-danger" onClick={() => open('reject')}>{t('apprReject')}</button></>}
        {link && <Link className="btn" to={link[0]!}>{link[1]}</Link>}
      </div>
      <Dialog open={ask !== null} role="alertdialog" title={t(ask === 'reject' ? 'apprRejectTitle' : 'apprApproveTitle')} onClose={() => setAsk(null)}
        footer={<><button className="btn" type="button" onClick={() => setAsk(null)}>{t('cancel')}</button><button className={`btn ${ask === 'reject' ? 'btn-danger' : 'btn-primary'}`} type="submit" form="ap-form" disabled={busy}>{busy ? t('confirmWorking') : t(ask === 'reject' ? 'apprReject' : 'apprApprove')}</button></>}>
        <form id="ap-form" className="form" onSubmit={submit} noValidate>
          <p style={{ margin: 0 }}>{a.title}</p>
          <FormErrors errors={errors} />
          {ask === 'approve'
            ? <div className="field"><label htmlFor="ap-pw">{t('confirmYourPassword')}</label><input id="ap-pw" className="input" type="password" autoComplete="current-password" value={text} onChange={(e) => setText(e.target.value)} /></div>
            : <div className="field"><label htmlFor="ap-why">{t('apprRejectWhy')}</label><input id="ap-why" className="input" autoComplete="off" maxLength={200} value={text} onChange={(e) => setText(e.target.value)} /></div>}
        </form>
      </Dialog>
    </>
  );
}
