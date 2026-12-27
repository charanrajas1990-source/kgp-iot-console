/** Client scope 3: summary cards, type strip as a filter, and the map. */
import { expect, test } from '@playwright/test';
import { shot } from './helpers.ts';

test('the summary cards match the list, and the type strip filters it', async ({ page }, info) => {
  await page.goto('/');
  const strip = page.getByRole('group', { name: 'Device types' });
  await expect(strip.getByRole('button').nth(1)).toBeVisible();
  const total = Number(await page.locator('.ann', { hasText: 'Total devices' }).locator('b').textContent());
  const fleet = await (await page.request.get('/api/fleet?pageSize=1')).json() as { total: number };
  expect(total).toBe(fleet.total);
  await expect(page.locator('.ann', { hasText: 'Device types' }).locator('b')).toHaveText(String(await strip.getByRole('button').count() - 1));
  const motor = strip.getByRole('button', { name: /^Motor Controller/ });
  const n = Number(await motor.locator('b').textContent());
  await motor.click();
  await expect(motor).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dcard')).toHaveCount(n);
  await expect(page.locator('.dcard-sub').first()).toContainText('Motor Controller');
  await shot(page, info, 'scope-type-strip');
  await motor.click();
  await expect(motor).toHaveAttribute('aria-pressed', 'false');
});

test('the map shows every placed device, groups near ones and opens a device card', async ({ page }, info) => {
  await page.goto('/map');
  const pins = page.locator('.map-box .leaflet-marker-icon');
  await expect(pins.first()).toBeVisible();
  const net = await (await page.request.get('/api/network')).json() as { sites: { stops: { id: string; name: string; lat?: number }[] }[] };
  const placed = net.sites.flatMap((s) => s.stops).filter((d) => d.lat !== undefined);
  await expect.poll(async () => (await pins.evaluateAll((els) => els.map((e) => (e.classList.contains('pin-many') ? Number(e.textContent) : 1)))).reduce((a, b) => a + b, 0)).toBe(placed.length);
  await page.waitForTimeout(1500);
  await shot(page, info, 'scope-map');
  await page.getByLabel('Search').fill(placed[0]!.name);
  await expect(pins).toHaveCount(1);
  await pins.first().focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.map-side').getByRole('link', { name: placed[0]!.name, exact: true })).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, info, 'scope-map-device');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});
