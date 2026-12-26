import { formatDateTime, type OutboxEmail } from '@kgp/shared';
import { t } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './manage/common.tsx';

/** Development only: the emails the console would have sent. The API route does not exist in production. */
export function DevOutbox() {
  const q = useLoad<{ emails: OutboxEmail[] }>('/dev/outbox');
  return (
    <>
      <PageHead title={t('outboxTitle')} lede={t('outboxLede')} actions={<button className="btn" onClick={q.reload}>{t('refresh')}</button>} />
      {q.error ? <LoadError error={q.error} onRetry={q.reload} /> : !q.data ? <Loading /> : q.data.emails.length === 0 ? (
        <div className="panel empty"><h3>{t('outboxEmpty')}</h3></div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {q.data.emails.map((e) => (
            <article key={e.id} className="panel">
              <div className="panel-head" style={{ display: 'block' }}>
                <h2 style={{ fontSize: 16 }}>{e.subject}</h2>
                <p className="mono" style={{ fontSize: 12.5 }}>{formatDateTime(e.at)} · To: {e.to.join(', ')}</p>
              </div>
              {/* Plain text, shown as text: never rendered as HTML. */}
              <pre className="codeblock" style={{ margin: 12, whiteSpace: 'pre-wrap' }}>{e.text}</pre>
            </article>
          ))}
        </div>
      )}
    </>
  );
}
