/** The look of the client's own admin site (28 December 2026): side menu, number cards, device tabs, sign-in card, summary report. */
import { expect, test, type Page } from '@playwright/test';
import { shot } from './helpers.ts';

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('the side menu: always there on a computer, a drawer on smaller screens', async ({ page }, info) => {
  await page.goto('/');
  const side = page.locator('#menu-panel');
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  if (page.viewportSize()!.width > 1100) {
    await expect(side.getByRole('heading', { name: 'IoT Management' })).toBeVisible();
    await expect(side.getByRole('link', { name: 'Fleet overview' }).and(page.locator('[aria-current="page"]'))).toBeVisible();
    await page.getByRole('button', { name: 'Hide the side menu' }).click();
    await expect(side).toBeHidden();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeInViewport();
    await page.reload();
    await expect(side).toBeHidden();
    await page.getByRole('button', { name: 'Show the side menu' }).click();
    await expect(side).toBeVisible();
    await page.goto('/map');
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    await expect(page.getByLabel('Search')).toBeFocused();
  } else {
    await expect(side).toBeHidden();
    await page.getByRole('button', { name: /^Menu/ }).click();
    await expect(side.getByRole('heading', { name: 'Administration' })).toBeVisible();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `screenshots/look-menu-${info.project.name}.png` });
    await page.keyboard.press('Escape');
    await expect(side).toBeHidden();
  }
});

test('the overview: number cards, and devices as boxes or as a list', async ({ page }, info) => {
  await page.goto('/');
  const n = async (label: string) => Number(await page.locator('.stats .ann', { hasText: label }).locator('b').first().textContent());
  await expect(page.locator('.stats .ann')).toHaveCount(5);
  const online = await n('% of all devices'); const total = await n('Total devices');
  expect(online).toBeGreaterThan(0);
  expect(online + await n('Not reporting now')).toBeLessThanOrEqual(total);
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `screenshots/look-overview-${info.project.name}.png` });
  if (page.viewportSize()!.width > 760) {
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Devices' }).getByRole('link').first()).toBeVisible();
    expect(await fits(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: `screenshots/look-list-${info.project.name}.png` });
    await page.getByRole('button', { name: 'Boxes', exact: true }).click();
    await expect(page.locator('.dcards').first()).toBeVisible();
  }
});

test('the device page: working or not, tabs by mouse and keyboard, and a tab that survives a reload', async ({ page }, info) => {
  await page.goto('/?q=GUNUPUDI');
  await page.getByRole('link', { name: /Details: GUNUPUDI-STREET-LIGHT/ }).first().click();
  await expect(page.locator('.hero-word')).toContainText(/Active|Inactive/);
  await expect(page.locator('.hero-word .onoff')).toHaveText(await page.locator('.hero-word b').innerText().then((x) => (/inactive/i.test(x) ? 'OFF' : 'ON')));
  await expect(page.getByRole('group', { name: 'Control' }).getByRole('button', { name: 'Manual ON' })).toBeVisible();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'look-device');
  await page.getByRole('tab', { name: 'Device details' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Visual data' })).toBeFocused();
  await expect(page.locator('.chart-box')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Visual data' })).toHaveAttribute('aria-selected', 'true');
  await page.waitForTimeout(800);
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'look-visual');
  await page.getByRole('tab', { name: 'Logs' }).click();
  await expect(page.getByRole('region', { name: 'Messages from the device' })).toBeVisible();
});

test('the sign-in card', async ({ browser }, info) => {
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: info.project.use.viewport! });
  const page = await ctx.newPage();
  await page.goto('/login');
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect(page.getByText('Everything in your hands')).toBeVisible();
  await expect(page.getByText(/^© 20\d\d KGP Inovation\. All rights reserved\.$/)).toBeVisible();
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `screenshots/look-login-${info.project.name}.png` });
  await ctx.close();
});

test('the fleet summary report, on screen and as a PDF', async ({ page }, info) => {
  await page.goto('/reports');
  await page.getByRole('link', { name: /^Fleet summary/ }).click();
  const summary = page.getByRole('region', { name: 'Summary', exact: true });
  await expect(summary).toContainText('Total devices');
  await expect(summary).toContainText('Energy used in the period');
  await expect(page.getByRole('region', { name: 'Device details' })).toContainText('Normal');
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `screenshots/look-report-${info.project.name}.png` });
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: /PDF/ }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toMatch(/^kgp-summary-.*\.pdf$/);
  await file.saveAs(`screenshots/look-report-${info.project.name}.pdf`);
});
