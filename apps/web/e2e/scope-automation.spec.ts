/** Client scope 1.7–1.10: schedules and calendar, scheduled reboots, automation rules, reporting speeds, Live view. */
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { shot, testUser } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

async function confirmWith(page: Page, reason: string, button: string) {
  const d = page.getByRole('alertdialog');
  await d.getByLabel('Reason').fill(reason);
  await d.getByLabel('Your password').fill(testUser().password);
  await d.getByRole('button', { name: button }).click();
}
const tag = (info: TestInfo) => `${info.project.name} ${Date.now().toString(36)}`;
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test('add a schedule with a festival date, see it in the calendar and on the device, delete it', async ({ page }, info) => {
  const name = `E2E lights ${tag(info)}`;
  await page.goto('/schedules');
  await page.getByRole('button', { name: 'Add schedule' }).click();
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await expect(page.getByText('Give the schedule a name.')).toBeVisible();
  await page.getByLabel('Schedule name').fill(name);
  await page.getByRole('button', { name: 'Add a date' }).click();
  await page.getByLabel('Note (optional)').fill('Festival');
  await shot(page, info, 'scope-schedule-form');
  await page.getByRole('button', { name: 'Save schedule' }).click();
  await confirmWith(page, 'Lights for the ward', 'Save schedule');
  await expect(page.getByRole('status').filter({ hasText: `${name} saved` })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText(/ON sunset \(\d+:\d\d PM\), OFF sunrise \(\d+:\d\d AM\)/);
  await noSideScroll(page);
  await shot(page, info, 'scope-schedules');
  await page.getByRole('button', { name: 'Calendar' }).click();
  await expect(page.getByRole('list', { name: 'Calendar' }).getByText('Festival').first()).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, 'scope-calendar');
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await row.getByRole('button', { name: `Delete: ${name}` }).click();
  await confirmWith(page, 'Test finished', 'Delete');
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
});

test('schedule a group reboot and cancel it', async ({ page }, info) => {
  const reason = `E2E reboot ${tag(info)}`;
  await page.goto('/schedules');
  await page.getByRole('button', { name: 'Schedule a reboot' }).click();
  const at = new Date(Date.now() + 330 * 60_000 + 40 * 86_400_000).toISOString().slice(0, 16);
  await page.getByLabel('Date and time (IST)').fill(at);
  await page.getByRole('button', { name: 'Schedule reboot', exact: true }).click();
  await confirmWith(page, reason, 'Schedule reboot');
  const row = page.getByRole('row').filter({ hasText: reason });
  await expect(row).toContainText('Waiting');
  await row.getByRole('button', { name: /Cancel reboot/ }).click();
  await confirmWith(page, 'Not needed', 'Cancel reboot');
  await expect(row).toContainText('Cancelled by');
});

test('add an automation rule, open its history, delete it', async ({ page }, info) => {
  const name = `E2E rule ${tag(info)}`;
  await page.goto('/automation');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await page.getByLabel('Rule name').fill(name);
  await page.getByLabel('Device to watch').selectOption({ label: 'OHSS-OVERHEAD-TANK' });
  await page.getByLabel('Reading', { exact: true }).selectOption({ label: 'Water Level (%)' });
  await page.getByLabel('Is', { exact: true }).selectOption({ label: 'above' });
  await page.getByLabel('Value').fill('101');
  await page.getByLabel('Alert text').fill('Tank is overflowing');
  await shot(page, info, 'scope-rule-form');
  await page.getByRole('button', { name: 'Save rule' }).click();
  await confirmWith(page, 'Watch the tank', 'Save rule');
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('Water Level above 101 %');
  await noSideScroll(page);
  await shot(page, info, 'scope-rules');
  await row.getByRole('button', { name: `History: ${name}` }).click();
  await expect(page.getByText('This rule has not run yet.')).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).last().click();
  await row.getByRole('button', { name: `Delete: ${name}` }).click();
  await confirmWith(page, 'Test finished', 'Delete');
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
});

test('reporting speeds per type, and Live view on a device page', async ({ page }, info) => {
  await page.goto('/settings/intervals');
  await expect(page.getByRole('row').filter({ hasText: 'Street Light' }).first()).toContainText('Power & Energy');
  await page.getByRole('button', { name: 'Edit: Weather Monitoring Station' }).click();
  await page.getByLabel('Idle interval (seconds)').fill('10');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('not shorter than the live interval')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await noSideScroll(page);
  await shot(page, info, 'scope-intervals');
  const list = await (await page.request.get('/api/automation/options')).json() as { devices: { id: string; name: string }[] };
  const dev = list.devices.find((d) => d.name.includes('TANK'))!;
  await page.goto(`/devices/${dev.id}`);
  await expect(page.getByRole('heading', { name: 'Schedule and Live view' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Live view/ })).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, 'scope-device-timing');
});
