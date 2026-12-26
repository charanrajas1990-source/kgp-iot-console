import { useState, type ChangeEvent } from 'react';
import { Link } from 'react-router';
import type { DeviceFile, ImportResult } from '@kgp/shared';
import { FormErrors } from '../../components/Dialog.tsx';
import { Icon } from '../../components/Icon.tsx';
import { api, ApiError, download } from '../../lib/api.ts';
import { t } from '../../lib/strings.ts';
import { PageHead } from './common.tsx';

const MAX_BYTES = 1024 * 1024;

export function ImportDevices() {
  const [file, setFile] = useState<DeviceFile | null>(null);
  const [fileName, setFileName] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [busy, setBusy] = useState<'' | 'check' | 'import'>('');

  const choose = async (e: ChangeEvent<HTMLInputElement>) => {
    setErrors([]); setResult(null); setFile(null);
    const f = e.target.files?.[0];
    if (!f) return;
    setFileName(f.name);
    if (f.size > MAX_BYTES) { setErrors([t('fileTooBig')]); return; }
    let parsed: unknown;
    try { parsed = JSON.parse(await f.text()); } catch { setErrors([t('fileNotJson')]); return; }
    const p = parsed as Partial<DeviceFile>;
    if (!p || p.format !== 'kgp-console-devices' || !Array.isArray(p.devices)) { setErrors([t('fileNotDevices')]); return; }
    setFile(p as DeviceFile);
    await send(p as DeviceFile, true);
  };

  const send = async (f: DeviceFile, dryRun: boolean) => {
    setBusy(dryRun ? 'check' : 'import');
    setErrors([]);
    try {
      setResult(await api<ImportResult>('POST', '/manage/devices/import', { dryRun, file: f }));
    } catch (err) {
      setErrors(err instanceof ApiError ? err.all : [t('loadFailed')]);
    } finally {
      setBusy('');
    }
  };

  const statusWord = (s: string) => (s === 'ok' ? t('rowOk') : s === 'created' ? t('rowCreated') : s === 'failed' ? t('rowFailed') : t('rowError'));
  const bad = result ? result.rows.filter((r) => r.status === 'error' || r.status === 'failed').length : 0;

  return (
    <>
      <Link to="/manage/devices" className="back"><Icon name="back" /> {t('devicesManageTitle')}</Link>
      <PageHead title={t('importTitle')} lede={t('importLede')}
        actions={<button className="btn" onClick={() => void download('/manage/devices/template', 'kgp-devices-template.json').catch((e: unknown) => setErrors([e instanceof ApiError ? e.message : t('downloadFailed')]))}><Icon name="download" /> {t('downloadTemplate')}</button>} />
      <section className="panel panel-body" style={{ display: 'grid', gap: 14 }}>
        <div className="field" style={{ maxWidth: 520 }}>
          <label htmlFor="imp-file">{t('chooseFile')}</label>
          <input id="imp-file" className="input" type="file" accept="application/json,.json" onChange={(e) => void choose(e)} style={{ paddingTop: 9 }} />
          {fileName && <span className="hint mono">{fileName}</span>}
        </div>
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
        {result && result.dryRun && bad === 0 && result.total > 0 && file && (
          <div><button className="btn btn-primary" onClick={() => void send(file, false)} disabled={Boolean(busy)}>{t('importNow', { n: result.total })}</button></div>
        )}
      </section>
      {result && result.rows.length > 0 && (
        <section className="panel" style={{ marginTop: 16 }}>
          <table className="ltable">
            <caption className="sr-only">{t('colResult')}</caption>
            <thead><tr><th scope="col" className="n">{t('colRow')}</th><th scope="col">{t('colDevice')}</th><th scope="col">{t('colResult')}</th></tr></thead>
            <tbody>
              {result.rows.map((r) => (
                <tr key={r.row}>
                  <td className="n" data-label={t('colRow')}>{r.row}</td>
                  <td className="primary-cell"><b>{r.name || '—'}</b><small>{r.slug}</small></td>
                  <td data-label={t('colResult')}>
                    <b className={r.status === 'error' || r.status === 'failed' ? 'mark mark-bad' : 'mark mark-ok'}>{statusWord(r.status)}</b>
                    {r.errors.length > 0 && <ul style={{ margin: '4px 0 0 18px', fontSize: 13.5 }}>{r.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
