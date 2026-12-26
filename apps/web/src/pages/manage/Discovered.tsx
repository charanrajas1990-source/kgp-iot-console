import { useState } from 'react';
import { Link } from 'react-router';
import { formatAgo, formatDateTime, formatNumber, getType, type DiscoveredDto } from '@kgp/shared';
import { api, ApiError } from '../../lib/api.ts';
import { useNow } from '../../lib/live.ts';
import { t } from '../../lib/strings.ts';
import { useLoad } from '../../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './common.tsx';

export function Discovered() {
  const { data, error, reload } = useLoad<{ discovered: DiscoveredDto[] }>('/manage/discovered');
  const now = useNow(30_000);
  const [actionError, setActionError] = useState('');
  const [busy, setBusy] = useState('');

  const setStatus = async (slug: string, to: 'ignore' | 'unignore') => {
    setBusy(slug); setActionError('');
    try { await api('POST', `/manage/discovered/${encodeURIComponent(slug)}/${to}`); reload(); } catch (e) { setActionError(e instanceof ApiError ? e.message : t('loadFailed')); } finally { setBusy(''); }
  };

  return (
    <>
      <PageHead title={t('discoveredTitle')} lede={t('discoveredLede')} actions={<button className="btn" onClick={reload}>{t('refresh')}</button>} />
      {actionError && <div className="error-box" role="alert" style={{ marginBottom: 16 }}>{actionError}</div>}
      {error ? <LoadError error={error} onRetry={reload} /> : !data ? <Loading /> : data.discovered.length === 0 ? (
        <div className="panel empty"><h3>{t('noDiscovered')}</h3><p>{t('noDiscoveredHint')}</p></div>
      ) : (
        <section className="panel">
          <table className="ltable">
            <caption className="sr-only">{t('discoveredTitle')}</caption>
            <thead><tr>
              <th scope="col">{t('colTopic')}</th><th scope="col">{t('colSuggested')}</th><th scope="col" className="n">{t('colMessages')}</th>
              <th scope="col">{t('colSeen')}</th><th scope="col">{t('colLastMessage')}</th><th scope="col"><span className="sr-only">{t('add')}</span></th>
            </tr></thead>
            <tbody>
              {data.discovered.map((d) => {
                const q = new URLSearchParams({ slug: d.slug, ...(d.suggestedType ? { type: d.suggestedType } : {}), ...(d.suggestedName ? { name: d.suggestedName } : {}) });
                return (
                  <tr key={d.slug} className={d.status === 'ignored' ? 'is-muted' : ''}>
                    <td className="primary-cell">
                      <b className="mono" style={{ fontFamily: 'var(--font-mono)', fontSize: 13.5 }}>{d.topic}</b>
                      {d.status === 'ignored' && <> <span className="tag">{t('ignoredTag')}</span></>}
                      <small>{t('colFirstSeen')}: {formatDateTime(d.firstSeenAt)}</small>
                    </td>
                    <td data-label={t('colSuggested')}>{d.suggestedType ? getType(d.suggestedType)?.label : t('unknownType')}{d.suggestedName && <small className="mono">{d.suggestedName}</small>}</td>
                    <td data-label={t('colMessages')} className="n">{formatNumber(d.messageCount)}</td>
                    <td data-label={t('colSeen')}>{formatAgo(d.lastSeenAt, now)}</td>
                    <td data-label={t('colLastMessage')} className="wide"><pre className="codeblock">{d.lastBody}</pre></td>
                    <td className="actions">
                      <div className="toolbar" style={{ justifyContent: 'flex-end' }}>
                        <Link className="btn btn-primary" to={`/manage/devices/new?${q.toString()}`}>{t('addThisDevice')}</Link>
                        <button className="btn" disabled={busy === d.slug} onClick={() => void setStatus(d.slug, d.status === 'ignored' ? 'unignore' : 'ignore')}>
                          {d.status === 'ignored' ? t('unignore') : t('ignore')}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
