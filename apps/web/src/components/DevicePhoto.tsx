import { useEffect, useRef, useState } from 'react';
import { photoPath, type PhotoInput } from '@kgp/shared';
import { shrinkPhoto } from '../lib/photo.ts';
import { t } from '../lib/strings.ts';
import { Dialog } from './Dialog.tsx';
import { TypePicture } from './Picture.tsx';

type Pictured = { id: string; name: string; typeKey: string; photoAt?: string | undefined };

/** The device's own photo, else the picture of its type. Decorative: the name always stands beside it. */
export function DevicePicture({ d, size }: { d: Pictured; size: number }) {
  const src = photoPath(d, 'small');
  const [bad, setBad] = useState('');
  if (!src || bad === src) return <TypePicture type={d.typeKey} size={size} />;
  return <img className="dev-pic" src={`/api${src}`} width={size} height={size} alt="" loading="lazy" decoding="async" onError={() => setBad(src)} />;
}

/** On the device's page: the photo, which opens large. */
export function DevicePhoto({ d }: { d: Pictured }) {
  const small = photoPath(d, 'small');
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState('');
  if (!small || bad === small) return null;
  return (
    <>
      <button type="button" className="dev-photo" onClick={() => setOpen(true)} aria-label={t('phOpen', { name: d.name })}>
        <img src={`/api${small}`} width={112} height={112} alt="" onError={() => setBad(small)} />
      </button>
      <Dialog open={open} title={d.name} onClose={() => setOpen(false)} className="photo-dialog"
        footer={<button className="btn" onClick={() => setOpen(false)} autoFocus>{t('close')}</button>}>
        <img className="photo-full" src={`/api${photoPath(d, 'full')}`} alt={t('phOf', { name: d.name })} />
      </Dialog>
    </>
  );
}

/** In the form. `value`: undefined leaves the photo as it is, null takes it away. */
export function PhotoField({ d, value, onChange, onBusy }: { d?: Pictured | undefined; value: PhotoInput | null | undefined; onChange: (v: PhotoInput | null | undefined) => void; onBusy: (b: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  // From "Add photo" on the device's page: straight to this field.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (location.hash === '#photo') { box.current?.scrollIntoView({ block: 'center' }); box.current?.querySelector<HTMLElement>('button')?.focus({ preventScroll: true }); } }, []);
  const saved = d && photoPath(d, 'small');
  const src = value ? `data:image/jpeg;base64,${value.small}` : value === undefined && saved ? `/api${saved}` : '';
  const choose = async (file: File) => {
    setError(''); setBusy(true); onBusy(true);
    try { const p = await shrinkPhoto(file); if (live.current) onChange(p); } catch { if (live.current) setError(t('phBad')); } finally { if (live.current) { setBusy(false); onBusy(false); } }
  };
  return (
    <div ref={box} className="field span-2" role="group" aria-labelledby="d-photo-l" aria-describedby="d-photo-h">
      <span className="field-label" id="d-photo-l">{t('phTitle')}</span>
      <div className="toolbar photo-field">
        {src && <img className="dev-pic" src={src} width={88} height={88} alt={t('phPreview')} />}
        <input ref={input} type="file" accept="image/*" hidden aria-label={t('phTitle')} onChange={(e) => { const f = e.target.files?.[0]; if (f) void choose(f); e.target.value = ''; }} />
        <button type="button" className="btn" onClick={() => input.current?.click()} disabled={busy}>{busy ? t('phWorking') : t(src ? 'phReplace' : 'phChoose')}</button>
        {src && <button type="button" className="btn btn-quiet" onClick={() => { setError(''); onChange(saved ? null : undefined); }} disabled={busy}>{t('phRemove')}</button>}
      </div>
      <span className="hint" id="d-photo-h">{t('phHint')}</span>
      {error && <div className="error-box" role="alert">{error}</div>}
    </div>
  );
}
