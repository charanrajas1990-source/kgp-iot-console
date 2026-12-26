import { Workbox } from 'workbox-window';

/** Set when a new version of the console has been downloaded and is waiting. */
let waiting: (() => void) | null = null;
const listeners = new Set<() => void>();
export const updateReady = () => waiting !== null;
export const onUpdateReady = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
export const applyUpdate = () => waiting?.();

/** Registers the service worker in production builds only. The dev server never uses one. */
export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  const wb = new Workbox('/sw.js');
  wb.addEventListener('waiting', () => {
    // The new version takes over at once. Pages are opened from the network first, so this page is
    // usually already the new version and nothing more happens. If it is still the old code, it reloads
    // by itself unless the person is in the middle of something (a dialog open, or typing): then the
    // console shows "A new version is ready" and they choose when.
    wb.addEventListener('controlling', () => {
      void runningOldVersion().then((old) => {
        if (!old) return;
        waiting = () => window.location.reload();
        if (SIGNED_OUT_PAGES.some((p) => window.location.pathname.startsWith(p)) || !busy()) { waiting(); return; }
        listeners.forEach((f) => f());
      });
    });
    wb.messageSkipWaiting();
  });
  void wb.register();
  // Look for a new version when the person comes back to the tab, and every 30 minutes.
  const check = () => { void wb.update().catch(() => { /* offline: try again later */ }); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.setInterval(check, 30 * 60_000);
}

const SIGNED_OUT_PAGES = ['/login', '/forgot-password', '/reset-password'];

/** The main script of this page, which changes with every version (its name has the build's hash). */
const mainScript = (doc: Document) => doc.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? '';

/** True when the server's current page loads a different main script from the one running here. */
async function runningOldVersion(): Promise<boolean> {
  try {
    const html = await (await fetch('/index.html', { cache: 'no-cache' })).text();
    const latest = mainScript(new DOMParser().parseFromString(html, 'text/html'));
    return latest !== '' && latest !== mainScript(document);
  } catch {
    return false; // offline: keep what is running
  }
}

/** In the middle of something: a dialog is open, or a text field or list has the focus. */
function busy(): boolean {
  if (document.querySelector('dialog[open], [role="dialog"]')) return true;
  const el = document.activeElement;
  return !!el && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement || (el as HTMLElement).isContentEditable);
}
