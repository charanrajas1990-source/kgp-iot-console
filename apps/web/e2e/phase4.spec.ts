import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { shot, signIn } from './helpers.ts';

/**
 * Phase 4: the installable app on a phone. One sign-in per run (the sign-in rate limit counts
 * successes too), then every check on the same page. The last test signs out.
 */
test.describe.configure({ mode: 'serial' });

const MOTOR = 'dev_7ad38370fa'; // BOREWELL-MOTOR-01, controllable
const NEVER_OPENED = 'dev_249e427e6b'; // HOSPITAL-BACKUP-GENERATOR-01, not opened in this run

let ctx: BrowserContext;
let page: Page;
/** Content-Security-Policy refusals logged by the browser during the whole run (Chrome and WebKit). */
const cspErrors: string[] = [];

test.beforeAll(async ({ browser }, info) => {
  ctx = await browser.newContext({ ...info.project.use });
  page = await ctx.newPage();
  page.on('console', (m) => { if (/Content Security Policy|Refused to (load|apply|execute|connect|frame)/i.test(m.text())) cspErrors.push(m.text()); });
  await signIn(page);
  // The service worker takes control after the first load.
  await page.waitForFunction(async () => (await navigator.serviceWorker.ready) && true, null, { timeout: 30_000 });
  await page.reload();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 15_000 }).toBe(true);
});
test.afterAll(async () => { await ctx?.close(); });

test('installable: manifest, icons and Apple touch icon', async ({}, info) => {
  const manifest = await page.evaluate(async () => {
    const href = document.querySelector('link[rel="manifest"]')!.getAttribute('href')!;
    return (await fetch(href)).json();
  });
  expect(manifest).toMatchObject({ name: 'KGP Inovation console', short_name: 'KGP Console', display: 'standalone', start_url: '/' });
  const purposes = manifest.icons.map((i: { purpose: string; sizes: string }) => `${i.purpose} ${i.sizes}`);
  expect(purposes).toEqual(expect.arrayContaining(['any 192x192', 'any 512x512', 'maskable 512x512']));
  for (const icon of manifest.icons) expect((await page.request.get(icon.src)).status()).toBe(200);
  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
  expect((await page.request.get(apple!)).headers()['content-type']).toContain('image/png');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
  await shot(page, info, 'p4-overview');
});

test('iPhone: shows "Add to Home Screen" help once; Install page explains both phones', async ({}, info) => {
  const hint = page.getByText('Add the console to your home screen');
  if (info.project.name === 'pwa-iphone') {
    await expect(hint).toBeVisible();
    await shot(page, info, 'p4-ios-hint');
    await page.locator('.hint-bar').getByRole('link', { name: 'How' }).click();
    await expect(page.getByRole('heading', { name: 'Install the console on your phone' })).toBeVisible();
    await expect(page.getByText('Scroll down and tap “Add to Home Screen”.')).toBeVisible();
    await page.locator('.hint-bar').getByRole('button', { name: 'Dismiss' }).click();
    await page.reload();
    await expect(hint).toHaveCount(0);
  } else {
    await expect(hint).toHaveCount(0); // Android Chrome has its own install prompt
    await page.goto('/install');
    await expect(page.getByText('Tap “Install app” or “Add to Home screen”.')).toBeVisible();
  }
  await shot(page, info, 'p4-install');
});

test('every button, link and field on the main screens is at least 44 px tall', async () => {
  const small: string[] = [];
  for (const path of ['/', `/devices/${MOTOR}`, '/alerts', '/install']) {
    await page.goto(path);
    await expect(page.locator('main h1, main h2').first()).toBeVisible();
    await page.waitForTimeout(800);
    small.push(...await page.evaluate((p) => {
      const out: string[] = [];
      for (const el of document.querySelectorAll<HTMLElement>('main a, main button, main input, main select, main textarea, header a, header button')) {
        const r = el.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
        // Links inside running text are exempt (WCAG 2.5.8 inline exception).
        if (el.tagName === 'A' && el.closest('p, li, small') && !el.classList.contains('btn')) continue;
        if (el.closest('.sr-only, svg')) continue;
        // A checkbox or radio is pressed through its whole label; measure that.
        const t = el as HTMLInputElement;
        if (t.tagName === 'INPUT' && (t.type === 'checkbox' || t.type === 'radio') && t.closest('label')) {
          const lr = t.closest('label')!.getBoundingClientRect();
          if (lr.height >= 43.5) continue;
        }
        if (r.height < 44 - 0.5) out.push(`${p} ${el.tagName.toLowerCase()} "${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 40)}" ${Math.round(r.height)} px`);
      }
      return out;
    }, path));
  }
  expect(small, small.join('\n')).toEqual([]);
});

test('offline: last readings with their time, control off, nothing sent', async ({}, info) => {
  // Open while online so a copy is saved.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  await page.goto(`/devices/${MOTOR}`);
  await expect(page.getByRole('group', { name: 'Control' }).locator('button:not([disabled])').first()).toBeVisible({ timeout: 20_000 });

  await ctx.setOffline(true);
  const commands: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET') commands.push(`${r.method()} ${r.url()}`); });

  await page.reload();
  await expect(page.getByRole('heading', { name: 'BOREWELL-MOTOR-01' })).toBeVisible();
  const bar = page.locator('.offline-bar');
  await expect(bar).toContainText(/Offline\. Showing readings saved at \d{1,2} \w{3} \d{4}(,| at) \d{2}:\d{2}/);
  await expect(bar).toContainText('control is off');
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await expect(page.getByText(/Last seen .* ago/)).toBeVisible(); // each reading keeps its own time
  await expect(page.getByText('Controls come back when the connection does.')).toBeVisible();
  await expect(page.getByRole('group', { name: 'Control' }).locator('button:not([disabled])')).toHaveCount(0);
  await shot(page, info, 'p4-offline-device');

  await page.goto('/');
  await expect(page.getByRole('link', { name: 'BOREWELL-MOTOR-01' }).first()).toBeVisible();
  await expect(bar).toBeVisible();
  await shot(page, info, 'p4-offline-overview');

  await page.goto(`/devices/${NEVER_OPENED}`);
  await expect(page.getByText('was not opened while online on this device')).toBeVisible();
  expect(commands).toEqual([]);

  await ctx.setOffline(false);
  await page.goto(`/devices/${MOTOR}`);
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Control' }).locator('button:not([disabled])').first()).toBeVisible({ timeout: 20_000 });
});

test('the saved copy of "me" holds no CSRF token', async () => {
  const saved = await page.evaluate(async () => {
    const c = await caches.open('kgp-saved-readings-v1');
    const r = await c.match('/api/auth/me');
    return r ? await r.json() : null;
  });
  expect(saved).toBeTruthy();
  expect(saved.csrfToken).toBeUndefined();
});

test('security headers: the app runs under the production Content-Security-Policy', async () => {
  const res = await page.request.get('/');
  expect(res.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(res.headers()['content-security-policy']).toContain("script-src 'self'");
  // Screenshots are not taken here: on WebKit, Playwright's screenshot adds its own <style> (to hide the
  // text cursor), which this policy rightly refuses. Only refusals caused by the app count.
  cspErrors.length = 0;
  for (const path of ['/', '/devices', `/devices/${MOTOR}`, '/alerts']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  await page.goto('/analytics');
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 15_000 });
  for (const path of ['/billing', '/reports']) {
    await page.goto(path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  expect(cspErrors).toEqual([]);
});

test('signing out deletes the saved readings', async ({}, info) => {
  expect(await page.evaluate(async () => (await caches.keys()).includes('kgp-saved-readings-v1'))).toBe(true);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).includes('kgp-saved-readings-v1'))).toBe(false);
  await ctx.setOffline(true);
  await page.goto(`/devices/${MOTOR}`);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible(); // nothing left to show
  await page.getByLabel('Email').fill('someone@example.test');
  await page.getByLabel('Password', { exact: true }).fill('anything at all');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('You are offline. Signing in needs a connection.');
  await shot(page, info, 'p4-offline-login');
  await ctx.setOffline(false);
});
