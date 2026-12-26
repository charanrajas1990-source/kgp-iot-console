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
    waiting = () => {
      wb.addEventListener('controlling', () => window.location.reload());
      wb.messageSkipWaiting();
    };
    // Signed-out pages hold nothing to lose: take the new version straight away. Elsewhere the
    // console shows "A new version is ready" and the person chooses when to reload.
    if (SIGNED_OUT_PAGES.some((p) => window.location.pathname.startsWith(p))) { waiting(); return; }
    listeners.forEach((f) => f());
  });
  void wb.register();
  // Look for a new version when the person comes back to the tab, and every 30 minutes.
  const check = () => { void wb.update().catch(() => { /* offline: try again later */ }); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  window.setInterval(check, 30 * 60_000);
}

const SIGNED_OUT_PAGES = ['/login', '/forgot-password', '/reset-password'];
