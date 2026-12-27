import { expect, test, type Page } from '@playwright/test';
import { testUser } from '../e2e/helpers.ts';

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => { if (!SHOTS) return; await page.waitForTimeout(500); await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true });

test('sign in, look around, control a device, and sign out', async ({ page }) => {
  const u = testUser();
  const problems: string[] = [];
  page.on('pageerror', (e) => problems.push(e.message));
  let sent = '';
  page.on('request', (r) => { if (r.method() === 'POST') sent += r.postData() ?? ''; });
  await page.goto('/');
  await button(page, 'Sign in').click();
  await expect(page.getByText('Enter your email and password.')).toBeVisible();
  await shot(page, '1-sign-in');
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password', { exact: true }).fill(u.password);
  await button(page, 'Sign in').click();
  await expect(button(page, /^\d+ Online$/)).toBeVisible();
  await shot(page, '2-overview');

  await page.getByRole('tab', { name: /Devices/ }).click();
  await expect(page.getByText(/^\d+ devices$/).filter({ visible: true })).toBeVisible();
  await shot(page, '3-devices');
  await button(page, 'Filters').click();
  await button(page, 'LTE').click();
  await shot(page, '4-filters');
  await button(page, /^Show \d+ devices$/).click();
  await expect(button(page, 'Filters (1)')).toBeVisible();
  await button(page, 'Filters (1)').click();
  await button(page, 'Clear filters').click();
  await button(page, /^Show \d+ devices$/).click();

  // A controllable device with the stronger warning.
  await page.getByLabel('Search name or location').fill('motor');
  await button(page, /motor.*Online/i).first().click();
  await expect(page.getByText('History', { exact: true })).toBeVisible();
  await expect(page.getByText(/lowest .* highest/).first()).toBeVisible();
  await shot(page, '5-device');
  await button(page, 'Force Run').click();
  await button(page, 'Send Force Run').click();
  await expect(page.getByText(/Write a short reason[\s\S]*Enter your password[\s\S]*checked it is safe/)).toBeVisible();
  await page.getByLabel('Reason').fill('Checking the phone app');
  await page.getByLabel('Your password').fill(u.password);
  await page.getByRole('checkbox', { name: 'I have checked that it is safe' }).click();
  await shot(page, '6-send');
  await button(page, 'Send Force Run').click();
  await expect(page.getByText('Confirmed by the device').first()).toBeVisible({ timeout: 45_000 });
  await shot(page, '7-confirmed');
  await page.getByLabel(/back/i).filter({ visible: true }).first().click();

  await page.getByRole('tab', { name: /Map/ }).click();
  await expect(button(page, 'Show all')).toBeVisible();
  await button(page, /devices here|Online|Offline|Low|High/).first().click();
  await page.waitForTimeout(2500);
  await shot(page, '8-map');
  await page.getByRole('tab', { name: /Alerts/ }).click();
  await expect(button(page, 'Not acknowledged')).toBeVisible();
  await page.waitForTimeout(1000);
  await shot(page, '9-alerts');
  await page.getByRole('tab', { name: /More/ }).click();
  await shot(page, '10-more');
  await button(page, 'Audit log').click();
  await expect(page.getByText('Checking the phone app').first()).toBeVisible();
  await shot(page, '11-audit');
  await page.getByLabel(/back/i).filter({ visible: true }).first().click();
  await button(page, 'Sign out').click();
  await expect(page.getByLabel('Email')).toBeVisible();
  expect(sent).toContain('sealed:v1:');
  expect(sent).not.toContain(u.password);
  expect(problems).toEqual([]);
});

/** Asks for a reboot of all devices as the first Admin; it waits for the second Admin. */
async function askReboot(page: Page, reason: string): Promise<void> {
  const ctx = await page.context().browser()!.newContext({ baseURL: 'http://localhost:8090' });
  const u = testUser();
  const me = await (await ctx.request.post('/api/auth/login', { data: { email: u.email, password: u.password } })).json() as { csrfToken: string };
  const { count } = await (await ctx.request.get('/api/commands/reboot-candidates')).json() as { count: number };
  const r = await ctx.request.post('/api/commands/reboot', { data: { confirmCount: count, reason, password: u.password }, headers: { 'x-csrf-token': me.csrfToken } });
  expect(r.ok(), await r.text()).toBe(true);
  await ctx.close();
}

test('a second Admin rejects a request; without a connection old values are marked', async ({ page }) => {
  const reason = `App check ${Date.now()}`;
  await askReboot(page, reason);
  const { approver } = testUser();
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.getByLabel('Email').fill(approver.email);
  await page.getByLabel('Password', { exact: true }).fill(approver.password);
  await button(page, 'Sign in').click();
  await button(page, /^Requests waiting: \d+$/).click();
  await button(page, /Reboot/).first().click();
  await expect(page.getByText(reason)).toBeVisible();
  await button(page, 'Approve').click();
  await button(page, 'Approve').last().click();
  await expect(page.getByText('Enter your password.')).toBeVisible();
  await button(page, 'Cancel').click();
  await button(page, 'Reject').click();
  await page.getByLabel('Why do you reject it?').fill('Not needed, app check');
  await button(page, 'Reject').last().click();
  await expect(page.getByText(/^Rejected by/)).toBeVisible();
  await shot(page, '12-rejected-dark');
  await page.reload();
  await expect(button(page, /^\d+ Online$/)).toBeVisible();
  await page.route('**/api/**', (r) => r.abort());
  await expect(page.getByText(/No connection\. Showing what was loaded at/)).toBeVisible({ timeout: 20_000 });
  await shot(page, '13-no-connection');
  await page.unroute('**/api/**');
  await expect(page.getByText(/No connection/)).toBeHidden({ timeout: 20_000 });
  await page.setViewportSize({ width: 1024, height: 768 });
  await shot(page, '14-tablet');
});
