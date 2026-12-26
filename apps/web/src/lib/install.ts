import { useEffect, useState } from 'react';

interface InstallPromptEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }

let deferred: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
// Chrome and Edge on Android and desktop offer an install prompt; keep it for our own Install button.
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as InstallPromptEvent; listeners.forEach((f) => f()); });
window.addEventListener('appinstalled', () => { deferred = null; listeners.forEach((f) => f()); });

/** Already opened from the home screen. */
export const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
/** iPhone or iPad (iPadOS reports itself as a Mac with touch). Safari there has no install prompt: people use Share, Add to Home Screen. */
export const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function useInstallPrompt(): { canPrompt: boolean; prompt: () => Promise<void> } {
  const [, setTick] = useState(0);
  useEffect(() => { const f = () => setTick((x) => x + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  return {
    canPrompt: Boolean(deferred),
    prompt: async () => { if (!deferred) return; await deferred.prompt(); await deferred.userChoice; deferred = null; listeners.forEach((f) => f()); },
  };
}

const HINT_KEY = 'kgp-ios-install-hint-dismissed';
export const iosHintDismissed = () => localStorage.getItem(HINT_KEY) === '1';
export const dismissIosHint = () => localStorage.setItem(HINT_KEY, '1');
