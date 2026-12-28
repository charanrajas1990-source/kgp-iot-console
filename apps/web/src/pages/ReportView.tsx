import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import {
  durationText, formatDateTime, formatNumber, REPORT_KEYS, REPORT_TITLES, REPORTS_NOW, zoneLabel,
  type ReportCell, type ReportColumn, type ReportDto, type ReportKey, type ReportSection,
} from '@kgp/shared';
import { FormErrors } from '../components/Dialog.tsx';
import { Icon } from '../components/Icon.tsx';
import { downloadTable } from '../lib/sheets.ts';
import { t, type StringKey } from '../lib/strings.ts';
import { useLoad } from '../lib/useLoad.ts';
import { LoadError, Loading, PageHead } from './manage/common.tsx';
import type { AutomationOptions } from './Schedules.tsx';

const ABOUT: Record<ReportKey, StringKey> = {
  summary: 'repSummary', energy: 'repEnergy', uptime: 'repUptime', readings: 'repReadings', alerts: 'repAlerts', commands: 'repCommands', firmware: 'repFirmware', inventory: 'repInventory',
};
const SYMBOL: Record<ReportKey, string> = { summary: 'overview', energy: 'bolt', uptime: 'clock', readings: 'chart', alerts: 'bell', commands: 'play', firmware: 'download', inventory: 'list' };
const PAGE = 50;
const istToday = (back = 0) => new Date(Date.now() + 330 * 60_000 - back * 86_400_000).toISOString().slice(0, 10);

/** Every report, with what it contains (Appendix A, "Reports home"). */
export function ReportsHome() {
  return (
    <>
      <PageHead title={t('repTitle')} lede={t('repLede')} />
      <ul className="report-list">
        {REPORT_KEYS.map((k) => <li key={k}><Link to={`/reports/${k}`}><i><Icon name={SYMBOL[k]} size={24} /></i><b>{REPORT_TITLES[k]}</b><span>{t(ABOUT[k])}</span></Link></li>)}
        <li><Link to="/reports/monthly"><i><Icon name="calendar" size={24} /></i><b>{t('reportsTitle')}</b><span>{t('repMonthly')}</span></Link></li>
      </ul>
    </>
  );
}

function text(v: ReportCell, c: ReportColumn): string {
  if (v === null || v === undefined || v === '') return '';
  if (c.kind === 'time') return formatDateTime(String(v));
  if (c.kind === 'seconds') return durationText(Number(v));
  if (c.kind === 'number') return formatNumber(Number(v), c.decimals ?? 0);
  return String(v);
}

function Section({ s, n }: { s: ReportSection; n: number }) {
  const [page, setPage] = useState(1);
  const pages = Math.max(1, Math.ceil(s.rows.length / PAGE));
  const at = Math.min(page, pages);
  const right = (c: ReportColumn) => (c.kind === 'number' || c.kind === 'seconds' ? 'n' : undefined);
  return (
    <section className="panel" style={{ marginTop: 16 }} aria-labelledby={`rs-${n}`}>
      <div className="panel-head"><h2 id={`rs-${n}`}>{s.title}</h2><p className="num">{t('repRows', { n: s.rows.length })}</p></div>
      {s.rows.length === 0 ? <p className="empty-line">{t('repEmpty')}</p> : (
        <div className="report-scroll">
          <table className="ltable">
            <caption className="sr-only">{s.title}</caption>
            <thead><tr>{s.columns.map((c) => <th key={c.label} scope="col" className={right(c)}>{c.label}</th>)}</tr></thead>
            <tbody>
              {s.rows.slice((at - 1) * PAGE, at * PAGE).map((r, i) => (
                <tr key={i}>{s.columns.map((c, j) => <td key={c.label} data-label={j ? c.label : undefined} className={j ? right(c) : 'primary-cell'}>{j ? <span>{text(r[j] ?? null, c) || '—'}</span> : <b>{text(r[j] ?? null, c) || '—'}</b>}</td>)}</tr>
              ))}
            </tbody>
            {s.total && <tfoot><tr>{s.columns.map((c, j) => <td key={c.label} data-label={j ? c.label : undefined} className={j ? right(c) : 'primary-cell'}><b>{text(s.total![j] ?? null, c) || '—'}</b></td>)}</tr></tfoot>}
          </table>
        </div>
      )}
      {pages > 1 && (
        <div className="pager">
          <button className="btn" disabled={at <= 1} onClick={() => setPage(at - 1)}>{t('prev')}</button>
          <span className="num">{t('pageOf', { page: at, pages })}</span>
          <button className="btn" disabled={at >= pages} onClick={() => setPage(at + 1)}>{t('next')}</button>
        </div>
      )}
    </section>
  );
}

export function ReportView() {
  const key = useParams()['report'] as ReportKey;
  const known = REPORT_KEYS.includes(key);
  const [params, setParams] = useSearchParams();
  const f = { from: params.get('from') ?? istToday(6), to: params.get('to') ?? istToday(), site: params.get('site') ?? '', type: params.get('type') ?? '', device: params.get('device') ?? '', group: params.get('group') ?? 'day' };
  const set = (patch: Partial<typeof f>) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) if (v) p.set(k, v); else p.delete(k);
    setParams(p, { replace: true });
  };
  const { data: opts } = useLoad<AutomationOptions>('/automation/options');
  const qs = new URLSearchParams(Object.entries(f).filter(([k, v]) => v && (k !== 'group' || key === 'energy'))).toString();
  const { data, error, reload } = useLoad<ReportDto>(known ? `/reports/table/${key}?${qs}` : null);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  if (!known) return <><PageHead title={t('repTitle')} /><p><Link className="btn" to="/reports">{t('repAll')}</Link></p></>;

  const now = REPORTS_NOW.includes(key);
  const devices = (opts?.devices ?? []).filter((d) => (!f.site || d.siteId === f.site) && (!f.type || d.typeKey === f.type));
  const save = async (format: 'xlsx' | 'pdf') => {
    if (!data) return;
    setBusy(true); setErrors([]);
    // Numbers stay numbers in Excel; times and lengths are written as on the screen.
    const cells = (s: ReportSection, r: ReportCell[]) => s.columns.map((c, j) => (c.kind === 'number' && format === 'xlsx' ? r[j] ?? null : text(r[j] ?? null, c)));
    const table = (s: ReportSection) => ({ title: s.title, head: s.columns.map((c) => c.label), rows: [...s.rows, ...(s.total ? [s.total] : [])].map((r) => cells(s, r)) });
    const [first, ...more] = data.sections.map(table);
    try {
      await downloadTable({
        fileName: `kgp-${key}-${now ? istToday() : `${data.from}-to-${data.to}`}`, title: data.title, subtitle: [...data.filters, `Made ${formatDateTime(data.generatedAt)} ${zoneLabel()}`, ...data.notes],
        head: first!.head, rows: first!.rows, firstTitle: first!.title, more,
      }, format);
    } catch { setErrors([t('repDownloadFailed')]); } finally { setBusy(false); }
  };

  return (
    <>
      <Link to="/reports" className="btn btn-quiet"><Icon name="back" /> {t('repAll')}</Link>
      <PageHead title={REPORT_TITLES[key]} lede={t(ABOUT[key])} actions={
        <div className="toolbar">
          <button className="btn" disabled={!data || busy} onClick={() => void save('xlsx')}><Icon name="download" /> {t('repExcel')}</button>
          <button className="btn" disabled={!data || busy} onClick={() => void save('pdf')}><Icon name="download" /> {t('repPdf')}</button>
        </div>
      } />
      <FormErrors errors={errors} />
      <section className="panel">
        <div className="filters" role="search">
          {!now && <>
            <div className="field"><label htmlFor="r-from">{t('repFrom')}</label><input id="r-from" className="input" type="date" max={istToday()} value={f.from} onChange={(e) => e.target.value && set({ from: e.target.value })} /></div>
            <div className="field"><label htmlFor="r-to">{t('repTo')}</label><input id="r-to" className="input" type="date" value={f.to} onChange={(e) => e.target.value && set({ to: e.target.value })} /></div>
          </>}
          <div className="field"><label htmlFor="r-site">{t('filterSite')}</label>
            <select id="r-site" className="select" value={f.site} onChange={(e) => set({ site: e.target.value, device: '' })}>
              <option value="">{t('allSites')}</option>{(opts?.sites ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="r-type">{t('filterType')}</label>
            <select id="r-type" className="select" value={f.type} onChange={(e) => set({ type: e.target.value, device: '' })}>
              <option value="">{t('allTypes')}</option>{(opts?.types ?? []).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select></div>
          <div className="field"><label htmlFor="r-dev">{t('colDevice')}</label>
            <select id="r-dev" className="select" value={f.device} onChange={(e) => set({ device: e.target.value })}>
              <option value="">{t('repAllDevices')}</option>{devices.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select></div>
          {key === 'energy' && (
            <div className="field"><label htmlFor="r-group">{t('repPer')}</label>
              <select id="r-group" className="select" value={f.group} onChange={(e) => set({ group: e.target.value })}>
                <option value="day">{t('repDay')}</option><option value="week">{t('repWeek')}</option><option value="month">{t('repMonth')}</option>
              </select></div>
          )}
        </div>
      </section>
      {error ? <LoadError error={error} onRetry={reload} /> : !data || data.report !== key ? <Loading /> : (
        <>
          {data.notes.length > 0 && <ul className="report-notes">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {data.sections.map((s, i) => <Section key={`${key}${s.title}`} s={s} n={i} />)}
        </>
      )}
    </>
  );
}
