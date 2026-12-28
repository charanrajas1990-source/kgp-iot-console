/** Client scope 9 to 11: settings, device types, notifications, protected passwords. */
import { expect, test } from '@playwright/test';
import { shot, testUser } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

test('settings: name, logo and connectivity save, and show everywhere', async ({ page }, info) => {
  await page.goto('/settings');
  const org = page.getByRole('region', { name: 'Organisation' });
  await expect(org.getByLabel('Organisation name')).toHaveValue('KGP Inovation');
  try {
    await org.getByLabel('Organisation name').fill('KGP Test Name');
    await org.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.brand-name:visible')).toContainText('KGP Test Name');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    await org.getByLabel('Logo', { exact: true }).first().setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: png });
    await expect(page.locator('.brand:visible img.org-logo')).toBeVisible();
    // Text dressed up as a picture is refused.
    await org.locator('#og-logo').setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('<svg onload=alert(1)>') });
    await expect(org.getByRole('alert')).toBeVisible();
  } finally {
    await org.getByRole('button', { name: 'Remove the logo' }).click();
    await expect(page.locator('.brand:visible img.org-logo')).toHaveCount(0);
    await org.getByLabel('Organisation name').fill('KGP Inovation');
    await org.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.brand-name:visible')).toContainText('KGP Inovation');
  }
  await expect(page.getByRole('region', { name: 'Connectivity' })).toContainText('Connected to the message broker');
  const keep = page.getByRole('region', { name: 'Data keeping' });
  await keep.getByLabel('Alerts (months)').fill('6');
  await expect(keep.getByRole('button', { name: 'Save' })).toBeDisabled();
  await expect(keep).toContainText('deletes older records for good');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, 'scope-settings');
});

test('every device type has a profile page entry', async ({ page }, info) => {
  await page.goto('/settings');
  await page.getByRole('link', { name: 'Device types' }).click();
  await expect(page.locator('.type-list > li')).toHaveCount(65);
  await page.getByLabel('Find a type').fill('tank');
  await expect(page.locator('.type-list')).toContainText('below 20 %');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, 'scope-device-types');
});

test('the password never leaves the browser in readable form', async ({ browser }) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await ctx.newPage();
  const u = testUser();
  await page.goto('/login');
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password', { exact: true }).fill(u.password);
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/auth/login'));
  await page.getByRole('button', { name: 'Sign in' }).click();
  const req = await sent;
  expect(req.postData()).toContain('sealed:v1:');
  expect(req.postData()).not.toContain(u.password);
  expect(req.headers()['x-kgp-nonce']).toBeTruthy();
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  await ctx.close();
});
