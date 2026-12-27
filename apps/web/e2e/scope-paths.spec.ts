import { expect, test } from '@playwright/test';
import { shot } from './helpers.ts';

/** Client scope: "Alert detail" (Appendix A), and the audit log's columns, days and files (5.2, 5.3). */
test('alert detail: what happened, the reading around it, and the device', async ({ page }, info) => {
  await page.goto('/alerts');
  await page.getByRole('button', { name: 'Last 30 days' }).click();
  const link = page.locator('table a[href^="/alerts/"]').first();
  await expect(link).toBeVisible();
  const words = (await link.textContent())!;
  // The list moves whenever a new alert arrives, so this one is opened by its own address.
  await page.goto((await link.getAttribute('href'))!);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(words);
  await expect(page.getByRole('heading', { name: 'What happened' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Earlier alerts of this device' })).toBeVisible();
  await page.waitForTimeout(600);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, 'scope-alert-detail');
  await page.getByRole('link', { name: 'Open the device' }).click();
  await expect(page).toHaveURL(/\/devices\//);
  await expect(page.getByText('Update status')).toBeVisible();
});

test('audit log: role and address, days, Excel and PDF', async ({ page }, info) => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
  await page.goto('/manage/audit');
  await page.getByLabel('From').fill(today);
  await page.getByLabel('To', { exact: true }).fill(today);
  await expect(page.getByLabel('Month')).toBeDisabled();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await expect(page.getByText(/^From (127\.0\.0\.1|::1|::ffff)/).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, 'scope-audit-days');
  for (const [name, end] of [['Excel', '.xlsx'], ['PDF', '.pdf'], ['CSV', '.csv']] as const) {
    const file = page.waitForEvent('download');
    await page.getByRole('button', { name: new RegExp(name) }).click();
    expect((await file).suggestedFilename()).toContain(end);
  }
});
