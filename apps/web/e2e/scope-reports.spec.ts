/** Client scope 4: seven reports, with filters, on screen and as Excel and PDF. */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { shot } from './helpers.ts';

const REPORTS = ['Energy usage', 'Device uptime', 'Readings summary', 'Alerts', 'Commands', 'Firmware', 'Device inventory'];

test('each of the seven reports opens and downloads as Excel and PDF', async ({ page }, info) => {
  test.setTimeout(120_000);
  await page.goto('/reports');
  await expect(page.getByRole('main').getByRole('link')).toHaveCount(9);
  await shot(page, info, 'scope-reports-home');
  for (const name of REPORTS) {
    await page.goto('/reports');
    await page.getByRole('main').getByRole('link').filter({ has: page.locator('b', { hasText: new RegExp(`^${name}$`) }) }).click();
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
    await expect(page.locator('main table').first()).toBeVisible({ timeout: 20_000 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), name).toBeLessThanOrEqual(0);
    for (const [button, magic] of [['Excel', 'PK'], ['PDF', '%PDF']] as const) {
      const d = page.waitForEvent('download');
      await page.getByRole('button', { name: button }).click();
      const file = await (await d).path();
      expect(readFileSync(file).subarray(0, magic.length).toString('latin1'), `${name} ${button}`).toBe(magic);
    }
    await shot(page, info, `scope-report-${name.toLowerCase().replace(/ /g, '-')}`);
  }
});

test('filters narrow a report and stay in the address', async ({ page }) => {
  await page.goto('/reports/inventory');
  await page.locator('#r-type').selectOption({ label: 'Tank Level Indicator' });
  await expect(page).toHaveURL(/type=tank/);
  const table = page.locator('main table').first();
  await expect(table.locator('tbody tr').first()).toContainText('Tank Level Indicator');
  await expect(table).not.toContainText('Motor Controller');
  await page.reload();
  await expect(page.locator('#r-type')).toHaveValue('tank');
});
