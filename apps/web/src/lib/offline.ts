import { useEffect, useState, useSyncExternalStore } from 'react';
import { API_CACHE } from './pwa-constants.ts';

/**
 * Whether the server can be reached, from what really happened, not only navigator.onLine
 * (which says "online" on a Wi-Fi with no internet). The API helper reports every answer here.
 */
class Connection {
  /** The last API call could not reach the server, or was answered from a saved copy. */
  unreachable = false;
  /** When the saved copy now on screen was received from the server. */
  savedAt: string | undefined;
  private listeners = new Set<() => void>();
  private version = 0;
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  private emit() { this.version++; for (const fn of this.listeners) fn(); }

  reached() {
    if (!this.unreachable && !this.savedAt) return;
    this.unreachable = false; this.savedAt = undefined; this.emit();
    for (const fn of this.onBack) fn();
  }
  failed() { if (!this.unreachable) { this.unreachable = true; this.emit(); } }
  savedCopy(at: string | undefined) {
    const older = !this.savedAt || (at && at < this.savedAt) ? at ?? this.savedAt : this.savedAt;
    if (this.unreachable && older === this.savedAt) return;
    this.unreachable = true; this.savedAt = older; this.emit();
  }
  private onBack = new Set<() => void>();
  /** Runs when the server answers again after being unreachable. */
  whenBack(fn: () => void) { this.onBack.add(fn); return () => { this.onBack.delete(fn); }; }
}
export const connection = new Connection();

function useBrowserOnline(): boolean {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOn(true);
    const b = () => setOn(false);
    window.addEventListener('online', a);
    window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}

/** Offline = the browser says so, or the server could not be reached. All control is off while offline. */
export function useOffline(): { offline: boolean; savedAt: string | undefined } {
  const online = useBrowserOnline();
  useSyncExternalStore(connection.subscribe, connection.getVersion);
  return { offline: !online || connection.unreachable, savedAt: connection.savedAt };
}

/** Deletes the saved readings kept for offline viewing. Called on sign-in, sign-out and when a session ends. */
export async function clearSavedData(): Promise<void> {
  try {
    if ('caches' in window) await caches.delete(API_CACHE);
    navigator.serviceWorker?.controller?.postMessage({ type: 'CLEAR_SAVED' });
  } catch { /* nothing saved, or storage blocked: nothing to clear */ }
}
