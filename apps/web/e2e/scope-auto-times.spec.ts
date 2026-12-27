import { expect, test, type Page } from '@playwright/test';
import { confirmWith, shot, testUser } from './helpers.ts';

/** Auto with ON and OFF times for one device, always or for a period. */
test.describe.configure({ mode: 'serial' });
const LIGHT = 'BOREWELL-MOTOR-01'; // answers commands, and has the stronger warning
const day = (n: number) => new Date(Date.now() + 330 * 60_000 + n * 86_400_000).toISOString().slice(0, 10);
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
const open = async (page: Page) => { await page.goto(`/?q=${LIGHT}`); await page.getByRole('link', { name: LIGHT, exact: true }).first().click(); await expect(page.getByRole('heading', { name: LIGHT })).toBeVisible(); };

test('the times are set on the device page, for a period, and shown where the device is shown', async ({ page }, info) => {
  await open(page);
  const panel = page.getByRole('region', { name: 'Schedule and Live view' });
  await expect(panel.getByRole('button', { name: /(Set|Change) the ON and OFF times|Set ON and OFF times/ })).toBeVisible();
  const old = panel.getByRole('button', { name: 'Remove this device’s own times' });
  if (await old.isVisible()) { await old.click(); await confirmWith(page, 'Start of the test', 'Remove this device’s own times'); await expect(old).toHaveCount(0); }

  await panel.getByRole('button', { name: 'Set ON and OFF times' }).click();
  const d = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await d.getByLabel('ON: time').or(d.locator('#ot-on-t')).first().fill('18:30');
  await d.locator('#ot-off-t').fill('23:15');
  await d.getByLabel('Only for a period').check();
  await d.getByLabel('First day').fill(day(0));
  await d.getByLabel('Last day').fill(day(3));
  await expect(d).toContainText('ON 6:30 PM, OFF 11:15 PM');
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'auto-times');
  await confirmWith(page, 'Festival week', 'Save the times');
  await expect(panel).toContainText('The times are saved.');
  await expect(panel).toContainText(/ON 6:30 PM, OFF 11:15 PM, .* to /);

  await page.goto(`/?q=${LIGHT}`);
  await page.goto('/schedules');
  await expect(page.getByRole('row').filter({ hasText: `${LIGHT}: own times` })).toContainText(/ to /);
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill(LIGHT);
  await expect(page.getByRole('row').filter({ hasText: LIGHT })).toBeVisible();
});

test('Auto asks which times to follow and can set them', async ({ page }, info) => {
  test.setTimeout(150_000);
  await open(page);
  await page.getByRole('group', { name: 'Control' }).getByRole('button', { name: 'Auto Mode' }).click();
  const d = page.getByRole('dialog').or(page.getByRole('alertdialog'));
  await expect(d.getByText('Which times should Auto follow?')).toBeVisible();
  await expect(d.getByRole('radio', { name: /^As now: ON 6:30 PM/ })).toBeChecked();
  await d.getByLabel('Set ON and OFF times for this device').check();
  await d.locator('#at-on-t').fill('00:00');
  await d.locator('#at-off-t').fill('23:59');
  await d.getByLabel('Always').check();
  await expect(d).toContainText('so the device switches ON shortly after');
  expect(await fits(page)).toBeLessThanOrEqual(0);
  await shot(page, info, 'auto-dialog');
  await d.getByLabel(/^Reason/).fill('Test of Auto');
  await d.getByLabel(/password/i).fill(testUser().password);
  await d.locator('label.check').last().getByRole('checkbox').check(); // the stronger warning of a motor
  await d.getByRole('button', { name: /Auto Mode/ }).click();
  await expect(d).toHaveCount(0);
  const history = page.getByRole('region', { name: 'Control' });
  await expect(page.getByRole('region', { name: 'Schedule and Live view' })).toContainText('ON 12:00 AM, OFF 11:59 PM', { timeout: 35_000 });
  // The console itself then switches it ON, because it is inside the ON time.
  await expect(history).toContainText(/ON since 00:00/, { timeout: 50_000 });
  await page.goto(`/?q=${LIGHT}`);
  await expect(page.locator('.dcard').first()).toContainText('ON 12:00 AM, OFF 11:59 PM');

  await open(page);
  await page.getByRole('button', { name: 'Remove this device’s own times' }).click();
  await confirmWith(page, 'End of the test', 'Remove this device’s own times');
  await expect(page.getByText('Removed. The device follows')).toBeVisible();
});
