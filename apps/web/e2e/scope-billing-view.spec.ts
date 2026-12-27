import { expect, test } from '@playwright/test';
import { shot } from './helpers.ts';

/** Billing as in the client's prototype: every location, one invoice per device, and the monitoring report. */
const fits = (page: import('@playwright/test').Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test('billing shows all locations, and "View invoice" opens one device’s invoice', async ({ page }, info) => {
  await page.goto('/billing?month=2026-11');
  const table = page.getByRole('region', { name: /Billed devices/ });
  await expect(table).toContainText('All sites');
  const rows = table.locator('tbody tr');
  await expect.poll(() => rows.count()).toBeGreaterThan(2);
  expect(new Set(await rows.locator('td:nth-child(3)').allInnerTexts()).size).toBeGreaterThan(1);
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'bill-all');

  // The invoice carries exactly the amount of its row.
  const row = rows.filter({ hasText: '₹' }).filter({ hasNotText: '—' }).first();
  const name = await row.locator('.primary-cell a').innerText();
  const amount = (await row.locator('td:nth-child(6)').innerText()).trim();
  await row.getByRole('button', { name: `View invoice: ${name}` }).click();
  const bill = page.getByRole('dialog', { name: 'Invoice' });
  for (const w of [name, 'Type', 'Site', 'Energy consumed', 'Tariff rate', 'Fixed', 'Total due']) await expect(bill).toContainText(w);
  await expect(bill.locator('.bill-total dd')).toHaveText(amount);
  await shot(page, info, 'bill-invoice');
  if (info.project.name === 'desktop-1440') {
    // On paper: the invoice alone, on one sheet.
    const pdf = await page.pdf({ format: 'A4' }).catch(() => null);
    if (pdf) expect((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBe(1);
    await page.emulateMedia({ media: 'print' });
    await page.screenshot({ path: info.outputPath('print.png') });
    await page.screenshot({ path: 'screenshots/bill-print.png' });
    await page.emulateMedia({ media: 'screen' });
  }
  await bill.getByRole('button', { name: 'Close' }).click();
  await expect(bill).toHaveCount(0);
});

test('the monitoring report filters by type and downloads', async ({ page }, info) => {
  await page.goto('/billing');
  await page.getByRole('button', { name: 'Monitoring report' }).click();
  const t = page.getByRole('region', { name: 'Monitoring report' });
  await expect(t.locator('tbody tr').first()).toBeVisible();
  await t.getByLabel('Type').selectOption('motor');
  await expect(t.locator('tbody tr').first()).toContainText('Motor Controller');
  const file = page.waitForEvent('download');
  await t.getByRole('button', { name: /Excel/ }).click();
  expect((await file).suggestedFilename()).toMatch(/\.xlsx$/);
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'bill-monitor');
});

test('the device list shows live state and reading, and asks before a reboot', async ({ page }, info) => {
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill('OHSS');
  const row = page.getByRole('row').filter({ hasText: 'OHSS-OVERHEAD-TANK' });
  await expect(row).toContainText('%');
  await row.getByRole('button', { name: /^Reboot/ }).click();
  const d = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await expect(d).toContainText('goes offline for a short while');
  await d.getByRole('button', { name: 'Cancel' }).click();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'list-live');
});

test('devices can be pasted as JSON, in the prototype’s own form', async ({ page }) => {
  await page.goto('/manage/devices/import');
  await page.getByText('Or paste JSON').click();
  const box = page.getByLabel(/Devices as JSON/);
  await box.fill('[{');
  await page.getByRole('button', { name: 'Check the text' }).click();
  await expect(page.getByText('This is not valid JSON.')).toBeVisible();
  await box.fill(`[{"type":"tank","name":"PASTE-TANK-${Date.now()}","location":"Bhimavaram","vendor":"AquaSense","conn":"WiFi"}]`);
  await page.getByRole('button', { name: 'Check the text' }).click();
  await expect(page.locator('.ok-box')).toBeVisible();
});
