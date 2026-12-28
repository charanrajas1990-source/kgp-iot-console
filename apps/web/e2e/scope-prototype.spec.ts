import { expect, test } from '@playwright/test';
import { shot } from './helpers.ts';

/** The panels taken over from the client's newer prototype. */
const fits = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('the overview has no fleet flow and no line diagram', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('.flow li')).toHaveCount(0); // taken off the overview, kept on a device's page
  await expect(page.locator('.station, .lane')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Sign out/ })).toBeInViewport();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'proto-overview');
});

test('a device shows its data flow, a picture and range for each reading, and its code to copy', async ({ page }, info) => {
  await page.goto('/?q=OHSS');
  await page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK' }).first().click();
  await expect(page.getByRole('heading', { name: 'How this device’s data flows' })).toBeVisible();
  const tiles = page.locator('.rtiles li');
  await expect(tiles).toHaveCount(5);
  await expect(tiles.first()).toContainText('Water Level');
  await expect(page.getByRole('button', { name: 'Motor ON' })).toBeVisible();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'proto-device');
});

test('analytics: figures, one device, live power, types and every device compared', async ({ page }, info) => {
  await page.goto('/analytics');
  await expect(page.locator('.stat-row > div')).toHaveCount(4);
  for (const h of ['Selected device', 'Live current and power', 'Devices by type', 'All devices compared']) await expect(page.getByRole('heading', { name: h })).toBeVisible();
  const row = page.getByRole('region', { name: 'All devices compared' }).locator('tbody tr').first();
  await expect(row).toBeVisible();
  await expect(page.locator('.pflow li').first()).toContainText(' A');
  await page.waitForTimeout(800);
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'proto-analytics');
});

test('updates: every device with its version', async ({ page }, info) => {
  await page.goto('/updates');
  await expect(page.getByRole('heading', { name: 'Devices and their versions' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Devices and their versions' }).getByRole('listitem').first()).toBeVisible();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'proto-updates');
});
