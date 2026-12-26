import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { formatAgo, formatNumber, type MessageDto } from '@kgp/shared';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { useNow } from '../../lib/live.ts';
import { t, type StringKey } from '../../lib/strings.ts';
import { LoadError, Loading, PageHead } from './common.tsx';

const MINUTES = 10;
const REFRESH_MS = 3000;
const RESULTS: MessageDto['result'][] = ['accepted', 'partial', 'rejected', 'duplicate', 'discovered', 'older'];
const word: Record<MessageDto['result'], StringKey> = {
  accepted: 'msgAccepted', partial: 'msgPartial', rejected: 'msgRejected', duplicate: 'msgDuplicate', discovered: 'msgDiscovered', older: 'msgOlder',
};
const time = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

interface Health { lastMessageAt?: string; accepted: number; rejected: number; duplicates: number; discovered: number; minutes: number; capped: boolean }

export function Messages() {
  const now = useNow(1000);
  const [tab, setTab] = useState<'recent' | 'rejected'>('recent');
  const [result, setResult] = useState('');
  const [q, setQ] = useState('');
  const [paused, setPaused] = useState(false);
  const [data, setData] = useState<{ messages: MessageDto[]; health?: Health } | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => { setData(null); }, [tab]);
  useEffect(() => {
    if (paused && data) return;
    let alive = true;
    const p = new URLSearchParams({ minutes: String(MINUTES), limit: '100' });
    if (result) p.set('result', result);
    if (q.trim()) p.set('q', q.trim());
    const path = tab === 'recent' ? `/manage/messages?${p.toString()}` : '/manage/messages/rejected';
    api<{ messages: MessageDto[]; health?: Health }>('GET', path)
      .then((d) => { if (alive) { setData(d); setError(null); } })
      .catch((e: unknown) => { if (alive) setError(e instanceof ApiError ? e : new ApiError(0, 'ERROR', t('loadFailed'))); });
    return () => { alive = false; };
  }, [tab, result, q, tick, paused]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (paused) return;
    const id = setInterval(() => setTick((x) => x + 1), REFRESH_MS);
    return () => clearInterval(id);
  }, [paused]);

  const h = data?.health;
  return (
    <>
      <PageHead title={t('messagesTitle')} lede={t('messagesLede', { m: MINUTES })}
        actions={tab === 'recent' && <button className="btn" onClick={() => setPaused(!paused)} aria-pressed={paused}><Icon name={paused ? 'play' : 'pause'} /> {paused ? t('resume') : t('pause')}</button>} />
      <div className="seg" role="group" aria-label="View" style={{ marginBottom: 12 }}>
        <button type="button" aria-pressed={tab === 'recent'} onClick={() => setTab('recent')}>{t('tabRecent')}</button>
        <button type="button" aria-pressed={tab === 'rejected'} onClick={() => setTab('rejected')}>{t('tabRejected')}</button>
      </div>
      <section className="panel">
        {tab === 'recent' && (
          <>
            {h && (
              <div className="health-line">
                <span>{h.lastMessageAt ? t('healthLast', { ago: formatAgo(h.lastMessageAt, now) }) : t('noMessages')}</span>
                <span className="num">{t('healthCounts', { m: h.minutes, a: formatNumber(h.accepted), r: formatNumber(h.rejected), d: formatNumber(h.duplicates), u: formatNumber(h.discovered) })}{h.capped ? ` ${t('healthCapped')}` : ''}</span>
              </div>
            )}
            <div className="filters" role="search" style={{ gridTemplateColumns: 'minmax(200px, 2fr) minmax(160px, 1fr)' }}>
              <div className="field"><label htmlFor="msg-q">{t('msgFilterText')}</label><input id="msg-q" className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false} /></div>
              <div className="field"><label htmlFor="msg-r">{t('fResult')}</label>
                <select id="msg-r" className="select" value={result} onChange={(e) => setResult(e.target.value)}>
                  <option value="">{t('allMessageResults')}</option>{RESULTS.map((r) => <option key={r} value={r}>{t(word[r])}</option>)}
                </select></div>
            </div>
            <p className="muted" role="status" style={{ fontSize: 14.5, padding: '8px 16px', borderBottom: '1px solid var(--line)' }}>{paused ? t('paused') : t('refreshing')}</p>
          </>
        )}
        {error && !data ? <LoadError error={error} onRetry={() => setTick((x) => x + 1)} /> : !data ? <Loading /> : data.messages.length === 0 ? (
          <div className="empty"><h3>{t('noMessages')}</h3><p>{t('noMessagesHint')}</p></div>
        ) : (
          <table className="ltable">
            <caption className="sr-only">{t('messagesTitle')}</caption>
            <thead><tr><th scope="col">{t('colTime')}</th><th scope="col">{t('colTopic')}</th><th scope="col">{t('fResult')}</th><th scope="col">{t('colBody')}</th></tr></thead>
            <tbody>
              {data.messages.map((m) => (
                <tr key={m.id}>
                  <td data-label={t('colTime')} className="num" style={{ whiteSpace: 'nowrap' }}>{time.format(new Date(m.at))}</td>
                  <td className="primary-cell">
                    {m.deviceId ? <Link to={`/devices/${m.deviceId}`} className="mono" style={{ fontFamily: 'var(--font-mono)', fontSize: 14.5 }}>{m.topic}</Link> : <b style={{ fontFamily: 'var(--font-mono)', fontSize: 14.5, overflowWrap: 'anywhere' }}>{m.topic}</b>}
                  </td>
                  <td data-label={t('fResult')}>
                    <span className={`result result-${m.result}`}>{t(word[m.result])}</span>
                    {m.reason && <small className="mono" style={{ whiteSpace: 'normal' }}>{m.reason}</small>}
                    {m.unknownFields?.length ? <small className="mono">{t('unknownFieldsNote', { f: m.unknownFields.join(', ') })}</small> : null}
                    {m.rejectedFields?.map((f) => <small key={f.key} className="mono">{f.key}: {f.reason}</small>)}
                  </td>
                  <td className="wide" data-label={t('colBody')}><pre className="codeblock">{m.body}</pre></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}
