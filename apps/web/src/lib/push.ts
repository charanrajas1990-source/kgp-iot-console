import { fromB64url } from '@kgp/shared';
import { api } from './api.ts';

/** Phone notifications need the service worker, so they work in the built app only, not on the dev server. */
export const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

const same = (a: ArrayBuffer | null, b: Uint8Array) => { const x = a && new Uint8Array(a); return !!x && x.length === b.length && x.every((v, i) => v === b[i]); };

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  return pushSupported() ? navigator.serviceWorker.getRegistration() : undefined;
}

export async function pushState(): Promise<'unsupported' | 'blocked' | 'on' | 'off'> {
  const reg = await registration();
  if (!reg) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  return Notification.permission === 'granted' && (await reg.pushManager.getSubscription()) ? 'on' : 'off';
}

async function subscribe(reg: ServiceWorkerRegistration, serverKey: string): Promise<void> {
  const key = fromB64url(serverKey);
  let sub = await reg.pushManager.getSubscription();
  // The server's key changed: an old subscription can no longer be used.
  if (sub && !same(sub.options.applicationServerKey, key)) { await sub.unsubscribe(); sub = null; }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const j = sub.toJSON();
  await api('POST', '/auth/push', { endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' });
}

/** Asks for permission. Call only from a click. */
export async function turnPushOn(serverKey: string): Promise<'on' | 'blocked' | 'unsupported'> {
  const reg = await registration();
  if (!reg) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return 'blocked';
  await subscribe(reg, serverKey);
  return 'on';
}

/** After sign-in: this device belongs to the person who is signed in now, with the server's current key. */
export async function refreshPush(serverKey: string | undefined): Promise<void> {
  if (serverKey && (await pushState()) === 'on') await subscribe((await registration())!, serverKey);
}

/** On sign-out or when turned off: nothing more arrives here for this person. */
export async function turnPushOff(): Promise<void> {
  const sub = await (await registration())?.pushManager.getSubscription();
  if (!sub) return;
  await api('POST', '/auth/push/remove', { endpoint: sub.endpoint }).catch(() => undefined);
  await sub.unsubscribe();
}
