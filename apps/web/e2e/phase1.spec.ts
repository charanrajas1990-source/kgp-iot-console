import { expect, test } from '@playwright/test';
import { scenario, shot, testUser } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

test.describe('signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('login: wrong password is refused, right password signs in', async ({ page }, info) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await shot(page, info, 'login');
  await page.getByLabel('Email').fill(testUser().email);
  await page.getByLabel('Password', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/login/);
  await page.getByLabel('Password', { exact: true }).fill(testUser().password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  // The session cookie is HttpOnly: page script cannot read it.
  expect(await page.evaluate(() => document.cookie)).not.toContain('kgp_session');
  await page.getByRole('button', { name: /Sign out/ }).click();
  await expect(page).toHaveURL(/\/login/);
  });
});

test('overview: network diagram from the database, devices problems first', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.getByText('SIMULATED DATA')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Network' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Bhimavaram:/ })).toBeVisible();
  await expect(page.locator('.dcard').first()).toBeVisible();
  const firstGroup = await page.locator('.dgroup-title').first().innerText();
  expect(firstGroup).toMatch(/attention|Offline|Waiting for first data/i) // never the healthy ones;
  // Accessible list equivalent
  await page.getByRole('button', { name: /Show as list/i }).click();
  await expect(page.locator('table.site-list')).toBeVisible();
  await page.getByRole('button', { name: /Show as diagram/i }).click();
  // Station filters the table
  await page.getByRole('button', { name: /^Palakollu:/ }).click();
  await expect(page).toHaveURL(/site=/);
  await expect(page.locator('.dcard .dcard-sub').first()).toHaveText(/^Palakollu/);
  await page.getByRole('button', { name: 'Show all sites' }).click();
  await page.waitForTimeout(1500);
  await shot(page, info, 'overview');
});

test('live update: an alert value from the device reaches the screen', async ({ page }, info) => {
  const slug = 'ohss-overhead-tank';
  await scenario(slug, 'normal');
  await page.goto('/?q=OHSS');
  await page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK' }).first().click();
  await expect(page.getByRole('heading', { name: 'OHSS-OVERHEAD-TANK' })).toBeVisible();
  await expect(page.locator('.dev-status .state')).toHaveText(/Reporting/, { timeout: 20_000 });
  await scenario(slug, 'alert');
  try {
    await expect(page.locator('.dev-status .state')).toHaveText(/Below normal/, { timeout: 20_000 });
    await expect(page.locator('.chart-box canvas')).toBeVisible();
    await page.waitForTimeout(800);
    await shot(page, info, 'device-alert');
  } finally {
    await scenario(slug, 'normal');
  }
  await expect(page.locator('.dev-status .state')).toHaveText(/Reporting/, { timeout: 20_000 });
});

test('device detail: instrument, readings and history', async ({ page }, info) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'BOREWELL-MOTOR-01' }).first().click();
  await expect(page.getByRole('heading', { name: 'Readings' })).toBeVisible();
  await expect(page.getByText('Monitoring only')).toHaveCount(0); // motor is controllable
  await expect(page.getByRole('group', { name: 'Control' })).toBeVisible(); // controls arrived in phase 3
  await page.getByRole('button', { name: '7 days' }).click();
  await expect(page.locator('.chart-box')).toBeVisible();
  await page.getByRole('button', { name: '24 hours' }).click();
  await page.waitForTimeout(1200);
  await shot(page, info, 'device-motor');
});

test('light by default, even on a device set to dark mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe('rgb(247, 250, 249)');
});

test('dark theme', async ({ page }, info) => {
  await page.goto('/');
  // On a phone the switch is in the menu.
  if (page.viewportSize()!.width <= 760) await page.getByRole('button', { name: /^Menu/ }).click();
  await page.getByRole('button', { name: /dark/i }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.waitForTimeout(1200);
  await shot(page, info, 'overview-dark');
  await page.getByRole('button', { name: 'Switch to light theme' }).click();
});

test('the Sign in button is always available and explains an empty field', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  await page.goto('/login');
  const button = page.getByRole('button', { name: 'Sign in' });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByRole('alert')).toHaveText('Enter your email and password, then press Sign in.');
  await expect(page).toHaveURL(/\/login$/);
  await ctx.close();
});

test('signing in waits for a server that is starting, and says "offline" only when the device is', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  let refused = 0;
  await page.route('**/api/auth/key', (r) => (refused++ < 3 ? r.fulfill({ status: 503, body: '' }) : r.continue()));
  // The sign-in itself is answered here, so no attempt is counted against the shared test account.
  await page.route('**/api/auth/login', (r) => r.fulfill({ status: 503, body: '' }));
  await page.goto('/login');
  await page.getByLabel('Email').fill('someone@kgp.test');
  await page.getByLabel('Password', { exact: true }).fill('not-a-real-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('The server is starting')).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole('alert')).toContainText('The server did not answer', { timeout: 20_000 });
  await expect(page.getByLabel('Password', { exact: true })).toHaveValue('not-a-real-password');
  await ctx.setOffline(true);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('You are offline');
  await ctx.close();
});

test('before the first device the overview helps to begin', async ({ page }) => {
  const site = { id: 'site_x', name: 'Bhimavaram', order: 1 };
  await page.route('**/api/network', (r) => r.fulfill({ json: { sites: [] } }));
  await page.route('**/api/fleet?*', (r) => r.fulfill({ json: { devices: [], total: 0, page: 1, pageSize: 50, sites: [site] } }));
  await page.goto('/');
  await expect(page.getByRole('list', { name: 'Getting started' })).toContainText('Sites added: 1.');
  await expect(page.locator('.ann')).toHaveCount(0);
  await page.getByRole('link', { name: 'Tank Level Indicator' }).click();
  await expect(page).toHaveURL(/\/manage\/devices\/new\?type=tank$/);
  await expect(page.getByLabel('Device type')).toHaveValue('tank');
});
