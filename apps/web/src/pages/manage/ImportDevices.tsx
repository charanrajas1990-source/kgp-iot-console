import { useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import { DEVICE_TYPE_KEYS, getType, type ApprovalDto, type DeviceFile, type DeviceFileRow, type ImportResult } from '@kgp/shared';
import { ConfirmDialog } from '../../components/ConfirmDialog.tsx';
import { FormErrors } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError } from '../../lib/api.ts';
import { downloadTable, readTable, rowsToObjects, SheetError, type CellValue, type TableFormat } from '../../lib/sheets.ts';
import { useApprovalSent } from '../../lib/approvals.ts';
import { t } from '../../lib/strings.ts';
import { PageHead } from './common.tsx';

/** Spreadsheet columns, in order. The header row of a file is matched to these, case and spaces ignored. */
export const DEVICE_COLUMNS = ['Name', 'Device ID', 'Type', 'Location', 'Connectivity', 'Vendor', 'Latitude', 'Longitude', 'Interval (seconds)', 'Command format', 'Can reboot'];

export function deviceRowCells(r: DeviceFileRow): CellValue[] {
  return [r.name, r.slug ?? '', getType(r.type)?.label ?? r.type, r.site, r.network, r.vendor ?? '', r.latitude ?? null, r.longitude ?? null,
    r.intervalSeconds ?? null, r.commandMode ?? '', r.canReboot === undefined ? '' : r.canReboot ? 'Yes' : 'No'];
}

const str = (v: CellValue) => (v === null || v === undefined ? '' : String(v).trim());
const num = (v: CellValue) => { const s = str(v); if (!s) return undefined; const n = Number(s); return Number.isFinite(n) ? n : NaN; };
const yes = (v: CellValue) => { const s = str(v).toLowerCase(); return s === '' ? undefined : ['yes', 'y', 'true', '1'].includes(s); };

/** One spreadsheet row as the server's import row. Bad cells are passed on, so the server names the problem. */
function toFileRow(o: Record<string, CellValue>): DeviceFileRow {
  const network = str(o.connectivity ?? o.conn ?? o.network).toLowerCase().replace(/[^a-z]/g, '');
  const mode = str(o.commandformat ?? o.commandmode).toLowerCase();
  const row: DeviceFileRow = {
    name: str(o.name), type: str(o.type), site: str(o.location ?? o.site),
    network: (network === 'lte' ? 'LTE' : network === 'wifi' ? 'WiFi' : str(o.connectivity ?? o.conn ?? o.network)) as 'WiFi' | 'LTE',
  };
  const slug = str(o.deviceid ?? o.slug ?? o.id);
  if (slug) row.slug = slug;
  if (str(o.vendor)) row.vendor = str(o.vendor);
  const lat = num(o.latitude); const lng = num(o.longitude);
  if (lat !== undefined) row.latitude = lat;
  if (lng !== undefined) row.longitude = lng;
  const iv = num(o.intervalseconds ?? o.interval);
  if (iv !== undefined) row.intervalSeconds = iv;
  if (mode === 'json' || mode === 'legacy') row.commandMode = mode;
  const reboot = yes(o.canreboot);
  if (reboot !== undefined) row.canReboot = reboot;
  return row;
}

/** JSON as this console or the client's prototype writes it: a list of devices, or an object with "devices". */
function readJson(text: string): Record<string, CellValue>[] {
  const v = JSON.parse(text) as unknown;
  const list = Array.isArray(v) ? v : (v as { devices?: unknown } | null)?.devices;
  if (!Array.isArray(list)) throw new SheetError(t('importJsonShape'));
  return list.map((o) => Object.fromEntries(Object.entries((o ?? {}) as Record<string, unknown>).filter(([, x]) => x === null || typeof x !== 'object').map(([k, x]) => [k.toLowerCase().replace(/[^a-z]/g, ''), x as CellValue])));
}

export function ImportDevices() {
  const [pasted, setPasted] = useState('');
  const [file, setFile] = useState<DeviceFile | null>(null);
  const [fileName, setFileName] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'import'>('');
  const sent = useApprovalSent();
  const [asking, setAsking] = useState(false);

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    setErrors([]); setResult(null); setFile(null);
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    await take(async () => (/\.json$/i.test(f.name) ? readJson(await f.text()) : rowsToObjects(await readTable(f))));
  };
  const paste = () => { setErrors([]); setResult(null); setFile(null); setFileName(''); void take(async () => readJson(pasted)); };
  const take = async (read: () => Promise<Record<string, CellValue>[]>) => {
    try {
      const rows = await read();
      if (!rows.length) { setErrors([t('importEmpty')]); return; }
      if (!('name' in rows[0]!) || !('type' in rows[0]!)) { setErrors([t('importNoHeader')]); return; }
      const parsed: DeviceFile = { format: 'kgp-console-devices', version: 1, devices: rows.map(toFileRow) };
      setFile(parsed);
      await check(parsed);
    } catch (err) {
      setErrors([err instanceof SheetError ? err.message : err instanceof SyntaxError ? t('importJsonBad') : t('importUnreadable')]);
    }
  };

  const check = async (f: DeviceFile) => {
    setBusy('check'); setErrors([]);
    try { setResult(await api<ImportResult>('POST', '/manage/devices/import', { dryRun: true, file: f })); } catch (err) { setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]); } finally { setBusy(''); }
  };

  const template = (format: TableFormat) => {
    const example: DeviceFileRow = { name: 'TANUKU-SMART-DUSTBIN-02', slug: 'tanuku-smart-dustbin-02', type: 'dustbin', site: 'Bhimavaram', network: 'LTE', vendor: '', latitude: 16.5449, longitude: 81.5212, intervalSeconds: 60, commandMode: 'json', canReboot: true };
    void downloadTable({ fileName: 'kgp-devices-template', title: 'Devices', head: DEVICE_COLUMNS, rows: [deviceRowCells(example)] }, format)
      .catch(() => setErrors([t('downloadFailed')]));
  };

  const errorReport = () => {
    if (!result || !file) return;
    const rows = result.rows.filter((r) => r.errors.length).map((r) => [r.row + 1, ...deviceRowCells(file.devices[r.row - 1]!), r.errors.join(' ')]);
    void downloadTable({ fileName: `kgp-import-errors-${fileName.replace(/\.[a-z]+$/i, '')}`, title: 'Import errors', head: ['Spreadsheet row', ...DEVICE_COLUMNS, 'Problem'], rows }, 'xlsx');
  };

  const statusWord = (s: string) => (s === 'ok' ? t('rowOk') : s === 'created' ? t('rowCreated') : s === 'failed' ? t('rowFailed') : t('rowError'));
  const bad = result ? result.rows.filter((r) => r.status === 'error' || r.status === 'failed').length : 0;

  return (
    <>
      <Link to="/manage/devices" className="back"><Icon name="back" /> {t('devicesManageTitle')}</Link>
      <PageHead title={t('importTitle')} lede={t('importLede')}
        actions={<>
          <button className="btn" onClick={() => template('xlsx')}><Icon name="download" /> {t('templateExcel')}</button>
          <button className="btn" onClick={() => template('csv')}><Icon name="download" /> {t('templateCsv')}</button>
        </>} />
      <section className="panel panel-body" style={{ display: 'grid', gap: 14 }}>
        <div className="field" style={{ maxWidth: 520 }}>
          <label htmlFor="imp-file">{t('chooseFile')}</label>
          <input id="imp-file" className="input" type="file" accept=".xlsx,.csv,.json,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={(e) => void choose(e)} style={{ paddingTop: 9 }} aria-describedby="imp-h" />
          <span className="hint" id="imp-h">{t('importColumns', { types: DEVICE_TYPE_KEYS.length })}</span>
          {fileName && <span className="hint mono">{fileName}</span>}
        </div>
        <details className="paste-json"><summary>{t('importPaste')}</summary>
          <div className="field"><label htmlFor="imp-json">{t('importPasteLabel')}</label>
            <textarea id="imp-json" className="input mono" rows={7} spellCheck={false} value={pasted} onChange={(e) => setPasted(e.target.value)} placeholder={'[\n  {"type":"tank","name":"WEST-ZONE-TANK-02","location":"Bhimavaram","vendor":"AquaSense","conn":"WiFi"}\n]'} /></div>
          <button className="btn" disabled={!pasted.trim() || Boolean(busy)} onClick={paste}>{t('importPasteCheck')}</button>
        </details>
        <FormErrors errors={errors} />
        <div role="status" aria-live="polite">
          {busy === 'check' && <p>{t('checking')}</p>}
          {busy === 'import' && <p>{t('importing')}</p>}
          {result && !busy && (
            result.dryRun
              ? bad === 0 ? <div className="ok-box">{t('importAllOk', { n: result.total })}</div> : <div className="warn-box">{t('importHasErrors', { bad, n: result.total })}</div>
              : <div className={result.created === result.total ? 'ok-box' : 'warn-box'}>{t('importDone', { created: result.created, n: result.total })} {result.created > 0 && <Link to="/manage/devices">{t('devicesManageTitle')}</Link>}</div>
          )}
        </div>
        <div className="toolbar">
          {result && result.dryRun && bad === 0 && result.total > 0 && file && (
            <button className="btn btn-primary" onClick={() => setAsking(true)} disabled={Boolean(busy)}>{t('importNow', { n: result.total })}</button>
          )}
          {result && bad > 0 && <button className="btn" onClick={errorReport}><Icon name="download" /> {t('importErrorReport')}</button>}
        </div>
      </section>
      {result && result.rows.length > 0 && (
        <section className="panel" style={{ marginTop: 16 }}>
          <table className="ltable">
            <caption className="sr-only">{t('colResult')}</caption>
            <thead><tr><th scope="col" className="n">{t('colRow')}</th><th scope="col">{t('colDevice')}</th><th scope="col">{t('colResult')}</th></tr></thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.row}>
                  <td className="n" data-label={t('colRow')}>{r.row + 1}</td>
                  <td className="primary-cell"><b>{r.name || '—'}</b><small>{r.slug}</small></td>
                  <td data-label={t('colResult')}>
                    <b className={r.status === 'error' || r.status === 'failed' ? 'mark mark-bad' : 'mark mark-ok'}>{statusWord(r.status)}</b>
                    {r.errors.length > 0 && <ul style={{ margin: '4px 0 0 18px', fontSize: 15 }}>{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      <ConfirmDialog open={asking} title={t('importConfirmTitle', { n: result?.total ?? 0 })} action={t('importNow', { n: result?.total ?? 0 })}
        onClose={() => setAsking(false)}
        onConfirm={async (confirm) => {
          setBusy('import');
          try {
            const r = await api<ImportResult & { approval?: ApprovalDto }>('POST', '/manage/devices/import', { dryRun: false, file, confirm });
            if (sent(r)) return;
            setResult(r); setAsking(false);
          } finally { setBusy(''); }
        }} />
    </>
  );
}
