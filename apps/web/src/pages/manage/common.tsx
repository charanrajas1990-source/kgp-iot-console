import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { ApiError } from '../../lib/api.ts';
import { t } from '../../lib/strings.ts';

export function PageHead({ title, lede, actions }: { title: string; lede?: string; actions?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {actions && <div className="toolbar">{actions}</div>}
    </div>
  );
}

export function LoadError({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <div className="panel empty" role="alert">
      <h3>{error.status === 403 ? 'You cannot open this page' : error.status === 404 ? 'Not found' : t('loadFailed')}</h3>
      <p>{error.status === 0 ? t('offlineNoCopy') : error.message}</p>
      {error.status !== 403 && error.status !== 404 && <p style={{ marginTop: 12 }}><button className="btn" onClick={onRetry}>{t('retry')}</button></p>}
      {(error.status === 403 || error.status === 404) && <p style={{ marginTop: 12 }}><Link to="/">{t('backToFleet')}</Link></p>}
    </div>
  );
}

export function Loading() {
  return <div className="panel panel-body" aria-busy="true">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ margin: '12px 0' }} />)}</div>;
}

/** A one-line success message that screen readers announce. */
export function Flash({ text }: { text: string | undefined }) {
  return <div role="status" aria-live="polite">{text ? <div className="ok-box" style={{ marginBottom: 16 }}>{text}</div> : null}</div>;
}
