/// <reference lib="webworker" />
/**
 * Service worker. Two jobs only:
 *  1. Keep the app shell (HTML, JS, CSS, fonts, icons) so the console opens without a connection.
 *  2. Keep the last copy of a few READ-ONLY screens so the last known readings can be shown offline.
 * It never stores or replays anything that changes data: no commands, control, sign-in, acknowledge.
 * Nothing is queued. The saved copies are deleted on sign-out and whenever the server says 401.
 */
import { clientsClaim } from 'workbox-core';
import { matchPrecache, precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { NetworkFirst } from 'workbox-strategies';
import { API_CACHE, OFFLINE_HEADER, SAVED_AT_HEADER } from '../src/lib/pwa-constants.ts';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: (string | { url: string; revision: string | null })[] };

// Single-page app: every page address opens index.html, except the API. The newest page is asked for
// first, so opening the console shows the latest version; the saved copy is used when the phone is
// offline or the network does not answer within 3 seconds.
const NAV_TIMEOUT_MS = 3000;
registerRoute(new NavigationRoute(async ({ request }) => {
  try {
    const res = await Promise.race([
      fetch(request),
      new Promise<never>((_, fail) => setTimeout(() => fail(new Error('timeout')), NAV_TIMEOUT_MS)),
    ]);
    if (res.ok && (res.headers.get('content-type') ?? '').includes('text/html')) return res;
  } catch { /* offline or slow: use the saved page */ }
  return (await matchPrecache('/index.html')) ?? Response.error();
}, { denylist: [/^\/api\//] }));

// Registered after the page rule above, so opening '/' asks the network first instead of the saved copy.
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

/** Read-only screens that may be kept for offline viewing. Everything else under /api goes straight to the network. */
const READ_ONLY = [/^\/api\/auth\/me$/, /^\/api\/network$/, /^\/api\/fleet$/, /^\/api\/devices\/[^/]+$/];

registerRoute(
  ({ url, request, sameOrigin }) => sameOrigin && request.method === 'GET' && READ_ONLY.some((r) => r.test(url.pathname)),
  new NetworkFirst({
    cacheName: API_CACHE,
    networkTimeoutSeconds: 6,
    plugins: [{
      // The server said "signed out": drop every saved copy at once.
      fetchDidSucceed: async ({ response }) => {
        if (response.status === 401) await caches.delete(API_CACHE);
        return response;
      },
      // Keep only good answers, stamped with when they were received. The CSRF token is removed
      // from the saved "me" so no secret sits in browser storage; it is fetched again when online.
      cacheWillUpdate: async ({ request, response }) => {
        if (!response || response.status !== 200) return null;
        const headers = new Headers(response.headers);
        headers.set(SAVED_AT_HEADER, new Date().toISOString());
        let body: BodyInit = await response.clone().arrayBuffer();
        if (new URL(request.url).pathname === '/api/auth/me') {
          const me = JSON.parse(new TextDecoder().decode(body)) as Record<string, unknown>;
          delete me.csrfToken;
          body = JSON.stringify(me);
          headers.delete('content-length');
        }
        return new Response(body, { status: 200, statusText: 'OK', headers });
      },
      // A copy served because the network failed is marked, so the screen can say it is offline.
      cachedResponseWillBeUsed: async ({ cachedResponse }) => {
        if (!cachedResponse) return null;
        const headers = new Headers(cachedResponse.headers);
        headers.set(OFFLINE_HEADER, '1');
        return new Response(await cachedResponse.arrayBuffer(), { status: 200, statusText: 'OK', headers });
      },
    }],
  }),
);

// Phone notifications. The message is text from our server; opening it goes only to a page of this console.
self.addEventListener('push', (event) => {
  let m: { title?: string; body?: string; url?: string; tag?: string } = {};
  try { m = event.data?.json() as typeof m; } catch { /* not ours: show the plain notice */ }
  event.waitUntil(self.registration.showNotification(m.title ?? 'Console', { body: m.body ?? '', icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { url: m.url ?? '/' }, ...(m.tag ? { tag: m.tag } : {}) }));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL(String((event.notification.data as { url?: string } | null)?.url ?? '/'), self.location.origin);
  if (url.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window' }))[0];
    if (open) { await open.focus(); await open.navigate(url.href).catch(() => undefined); } else await self.clients.openWindow(url.href);
  })());
});

self.addEventListener('message', (event) => {
  const type = (event.data as { type?: string } | null)?.type;
  if (type === 'SKIP_WAITING') void self.skipWaiting();
  if (type === 'CLEAR_SAVED') event.waitUntil(caches.delete(API_CACHE));
});
clientsClaim();
