import { useEffect, useState } from 'react';
import { download } from '../lib/api.ts';
import { t } from '../lib/strings.ts';
import { Dialog } from './Dialog.tsx';
import { Icon } from './Icon.tsx';

/** The device's Arduino code to read, copy or download. */
export function CodeDialog({ id, slug, onClose }: { id: string; slug: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => {
    let alive = true;
    fetch(`/api/devices/${encodeURIComponent(id)}/starter-code`, { credentials: 'same-origin' })
      .then(async (r) => { if (!r.ok) throw new Error(); const x = await r.text(); if (alive) setText(x); })
      .catch(() => { if (alive) setNote(t('downloadFailed')); });
    return () => { alive = false; };
  }, [id]);
  const copy = () => navigator.clipboard.writeText(text).then(() => setNote(t('codeCopied')), () => setNote(t('codeCopyFailed')));
  return (
    <Dialog open title={t('inoTitle', { file: `${slug}.ino` })} onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>{t('close')}</button><button className="btn" disabled={!text} onClick={() => void copy()}><Icon name="copy" /> {t('codeCopy')}</button>
        <button className="btn btn-primary" disabled={!text} onClick={() => void download(`/devices/${id}/starter-code`, `${slug}.ino`).catch(() => setNote(t('downloadFailed')))}><Icon name="download" /> {t('cgDownload')}</button></>}>
      <p role="status">{note}</p>
      <textarea className="input code-view" readOnly value={text || t('loading')} aria-label={t('inoTitle', { file: `${slug}.ino` })} spellCheck={false} />
    </Dialog>
  );
}
