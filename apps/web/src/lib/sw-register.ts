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
    listeners.forEach((f) => f());
  });
  void wb.register();
}
