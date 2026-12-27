import { useEffect, useId, useRef, type ReactNode } from 'react';

/**
 * A modal dialog on the native <dialog> element: the browser keeps focus inside, Escape closes it,
 * and focus returns to the button that opened it.
 */
export function Dialog({ open, title, onClose, children, footer, role = 'dialog', className = '' }: {
  open: boolean; title: string; onClose: () => void; children: ReactNode; footer: ReactNode; role?: 'dialog' | 'alertdialog'; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  // The browser reports every close, also one the page asked for by `open`: only the user's own is passed on.
  const wanted = useRef(open);
  wanted.current = open;
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className={`dialog ${className}`} role={role} aria-labelledby={`${id}-t`} onClose={() => { if (wanted.current) onClose(); }} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      {open && (
        <>
          <div className="dialog-head"><h2 id={`${id}-t`}>{title}</h2></div>
          <div className="dialog-body">{children}</div>
          <div className="dialog-foot">{footer}</div>
        </>
      )}
    </dialog>
  );
}

/** Errors from the server, listed next to the form they belong to. */
export function FormErrors({ errors, id }: { errors: string[]; id?: string }) {
  if (!errors.length) return null;
  return (
    <div className="error-box" role="alert" id={id} tabIndex={-1}>
      {errors.length === 1 ? errors[0] : <><b>Check the form:</b><ul>{errors.map((e) => <li key={e}>{e}</li>)}</ul></>}
    </div>
  );
}
