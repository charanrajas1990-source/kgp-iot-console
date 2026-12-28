import { expect, test, type Page } from '@playwright/test';
import { shot } from './helpers.ts';

/**
 * Phase 5 runs on the simulated history from `pnpm --filter @kgp/api seed-history`. November 2026
 * has two planted problems: Palakollu's street light stops sending on 28 Nov (missing end) and
 * Tadepalligudem's smart meter is reset on 12 Nov.
 */
test.describe.configure({ mode: 'serial' });
const MONTH = '2026-11';

async function nav(page: Page, name: string) {
  await expect(page.locator('header.topbar')).toBeVisible();
  const menu = page.getByRole('button', { name: /^Menu$/ });
  if (await menu.isVisible()) {
    await menu.click();
    await page.locator('#menu-panel').getByRole('link', { name, exact: true }).click();
  } else {
    await page.locator('#menu-panel').getByRole('link', { name, exact: true }).click();
  }
}

test('settings: invoice details can be filled in', async ({ page }) => {
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Invoice details' });
  await expect(section).toBeVisible();
  await section.getByLabel('Address').fill('Development address (simulated)\nBhimavaram, Andhra Pradesh');
  await section.getByRole('button', { name: 'Save invoice details' }).click();
  await expect(page.locator('.ok-box')).toContainText('Settings saved.');
});

test('billing: a flagged month is held for review, then issued with a running number', async ({ page }, info) => {
  await page.goto('/');
  await nav(page, 'Billing');
  await expect(page.getByRole('heading', { name: 'Billing', level: 1 })).toBeVisible();
  await page.goto(`/billing?month=${MONTH}&site=site_palakollu`);
  const lines = page.getByRole('region', { name: /Billed devices/ });
  await expect(lines).toContainText('PALAKOLLU-STREET-LIGHT');

  // Start clean: earlier runs leave an invoice for this month.
  const open = lines.getByRole('link', { name: /Open (draft|invoice)/ });
  if (await open.isVisible()) {
    await open.click();
    await expect(page.locator('#inv-title')).toBeVisible();
    if (await page.getByRole('button', { name: 'Void invoice' }).isVisible()) {
      await page.getByRole('button', { name: 'Void invoice' }).click();
      const d = page.getByRole('alertdialog');
      await d.getByLabel('Reason (printed on the void invoice)').fill('End-to-end test run, replaced');
      await d.getByRole('button', { name: 'Void invoice' }).click();
      await expect(page.locator('.invoice-banner')).toContainText('Void on');
    } else {
      await page.getByRole('button', { name: 'Delete draft' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Delete draft' }).click();
      await expect(page).toHaveURL(/\/billing\?/);
    }
    await page.goto(`/billing?month=${MONTH}&site=site_palakollu`);
  }
  // Without an invoice, the month is judged afresh.
  await expect(lines).toContainText('Needs review');
  await expect(lines).toContainText('The last reading was on 27 Nov');
  await shot(page, info, 'p5-billing-flagged');

  await lines.getByRole('button', { name: 'Make invoice' }).click();
  await expect(page.getByRole('heading', { name: /Draft invoice/ })).toBeVisible();
  await expect(page.locator('.invoice-banner')).toContainText('Draft. This is not an invoice yet');

  // Issuing is refused until the flagged line has a decision.
  await page.getByRole('button', { name: 'Issue invoice' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.getByRole('alert').first()).toContainText('Review the flagged line first');

  const review = page.getByRole('region', { name: 'Review flagged devices' });
  await review.getByLabel('Note (why)').fill('Light was off for repairs 28–30 Nov; readings checked');
  await review.getByRole('button', { name: 'Bill measured usage' }).click();
  await expect(review).toContainText('Every flagged device has a decision.');
  await shot(page, info, 'p5-invoice-draft');

  await page.getByRole('button', { name: 'Issue invoice' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('locked for good');
  await dialog.getByRole('button', { name: 'Issue invoice' }).click();
  await expect(page.locator('.ok-box')).toContainText(/Invoice KGP\/\d{4}-\d{2}\/\d{4} issued/);
  await expect(page.getByRole('heading', { name: /^Invoice/ })).toContainText('Issued');
  await expect(page.locator('.invoice-words')).toContainText(/^Amount in words: Rupees .* Only$/);
  await expect(page.getByRole('button', { name: 'Print or save as PDF' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete draft' })).toHaveCount(0);
  await shot(page, info, 'p5-invoice-issued');
});

test('billing: solar is reported apart, and a reset meter is flagged', async ({ page }, info) => {
  await page.goto(`/billing?month=${MONTH}&site=site_tadepalligudem`);
  await expect(page.getByRole('region', { name: /Billed devices/ })).toContainText('went down once');
  await expect(page.getByRole('region', { name: /Solar generation/ })).toContainText('ROOFTOP-SOLAR-ANALYZER');
  await shot(page, info, 'p5-billing-reset-solar');
});

test('reports: monthly table and CSV', async ({ page }, info) => {
  await page.goto('/');
  await nav(page, 'Reports');
  await page.getByRole('main').getByRole('link', { name: /one month/ }).click();
  await page.getByLabel('Month').selectOption(MONTH);
  const table = page.getByRole('table', { name: /Reports, November 2026/ });
  await expect(table).toContainText('BOREWELL-MOTOR-01');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download CSV' }).click();
  expect((await download).suggestedFilename()).toBe(`kgp-monthly-report-${MONTH}.csv`);
  await shot(page, info, 'p5-reports');
});

test('analytics: energy, fleet mix and comparison', async ({ page }, info) => {
  await page.goto('/');
  await nav(page, 'Analytics');
  await expect(page.getByRole('region', { name: 'Energy per day' }).locator('canvas')).toBeVisible();
  const mix = page.getByRole('region', { name: 'Fleet now' });
  await expect(mix.getByRole('table', { name: 'By site' })).toContainText('Bhimavaram');
  const cmp = page.getByRole('region', { name: 'Compare devices' });
  await cmp.getByLabel('Device type').selectOption({ label: 'Street Light' });
  await cmp.getByLabel(/GUNUPUDI-STREET-LIGHT/).check();
  await cmp.getByLabel(/PALAKOLLU-STREET-LIGHT/).check();
  await expect(cmp.locator('canvas')).toBeVisible();
  await cmp.getByText('Show as a table').click();
  await expect(cmp.getByRole('table')).toContainText('GUNUPUDI-STREET-LIGHT');
  await shot(page, info, 'p5-analytics');
});
