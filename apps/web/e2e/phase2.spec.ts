import { expect, test, type Page } from '@playwright/test';
import { approve, confirmWith, finishAddUser, SIM, shot } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

/** Opens a screen from the navigation: inline on wide screens, from the Menu on smaller ones. */
async function nav(page: Page, name: string) {
  await expect(page.locator('header.topbar')).toBeVisible();
  const menu = page.getByRole('button', { name: /^Menu$/ });
  if (await menu.isVisible()) {
    await menu.click();
    await page.locator('#menu-panel').getByRole('link', { name }).click();
  } else {
    await page.locator('#menu-panel').getByRole('link', { name }).click();
  }
}

test('devices: add a device, see it listed, then archive it', async ({ page }, info) => {
  const name = `E2E-TANK-${info.project.name.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  await page.goto('/');
  await nav(page, 'Devices');
  await expect(page.getByRole('heading', { name: 'Devices', level: 1 })).toBeVisible();
  await shot(page, info, 'p2-devices');
  await page.getByLabel('Search').fill('OHSS'); // the list shows 50 at a time
  await expect(page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'Add device' }).click();
  await page.getByRole('button', { name: 'Add device' }).click();
  await expect(page.getByRole('alert')).toContainText('Choose a device type');
  await page.getByLabel('Name').fill(name);
  await expect(page.getByLabel('Device ID (MQTT topic)')).toHaveValue(name.toLowerCase());
  await page.getByLabel('Device type').selectOption({ label: 'Tank Level Indicator' });
  await page.getByLabel('Site').selectOption({ label: 'Undi' });
  await page.getByText('LTE', { exact: true }).click();
  await shot(page, info, 'p2-device-form');
  await page.getByRole('button', { name: 'Add device' }).click();
  // Adding asks for the password and a reason (client scope 1.2).
  await confirmWith(page, 'New tank at Undi', 'Add device');
  await approve(page); // and a second Admin agrees (client scope 8)
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill(name);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();

  await page.getByRole('link', { name: `Edit ${name}` }).click();
  await expect(page.getByLabel('Device ID (MQTT topic)')).toHaveAttribute('readonly', '');
  await page.getByRole('button', { name: 'Archive device' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('History is kept');
  await dialog.getByRole('button', { name: 'Archive device' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Archived' })).toBeVisible();
});

test('discovered: an unknown topic appears and can be added with the form filled in', async ({ page }, info) => {
  await fetch(`${SIM}/unregistered`, { method: 'POST' });
  await page.goto('/');
  await nav(page, 'Discovered');
  const row = page.getByRole('row').filter({ hasText: 'devices/unknown-test-device-99/telemetry' });
  await expect(row).toBeVisible();
  await shot(page, info, 'p2-discovered');
  await row.getByRole('link', { name: 'Add this device' }).click();
  await expect(page.getByLabel('Device ID (MQTT topic)')).toHaveValue('unknown-test-device-99');
  await expect(page.getByLabel('Name')).toHaveValue('UNKNOWN-TEST-DEVICE-99');
  await expect(page.getByText('Adding the device found on topic')).toBeVisible();
});

test('users: add a Viewer who must set a password, and who sees no admin screens', async ({ page, browser }, info) => {
  const email = `viewer-${info.project.name}-${Date.now().toString(36)}@kgp.test`;
  await page.goto('/');
  await nav(page, 'Users');
  await expect(page.getByRole('heading', { name: 'Users & Roles' })).toBeVisible();
  await page.getByRole('button', { name: 'Add user' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill('Test Viewer');
  await form.getByLabel('Email').fill(email);
  await form.getByText('Viewer', { exact: true }).click();
  await form.getByRole('checkbox', { name: 'Palakollu', exact: true }).check();
  await shot(page, info, 'p2-user-form');
  await form.getByRole('button', { name: 'Add user' }).click();
  const otp = await finishAddUser(page, email);
  const otpDialog = page.getByRole('alertdialog');
  await shot(page, info, 'p2-user-otp');
  await otpDialog.getByRole('button', { name: 'I have noted it' }).click();
  await expect(page.getByRole('row').filter({ hasText: email })).toContainText('Must set a password');

  // The new person signs in, is made to choose a password, and sees only their site.
  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: page.viewportSize()! });
  const p2 = await ctx.newPage();
  await p2.goto('/login');
  await p2.getByLabel('Email').fill(email);
  await p2.getByLabel('Password', { exact: true }).fill(otp);
  await p2.getByRole('button', { name: 'Sign in' }).click();
  await expect(p2).toHaveURL(/change-password/);
  const pw = `viewer-pass-${Date.now()}`;
  await p2.getByLabel('Current (one-time) password').fill(otp);
  await p2.getByLabel('New password', { exact: true }).fill(pw);
  await p2.getByLabel('Type the new password again').fill(pw);
  await p2.getByRole('button', { name: /Save/ }).click();
  await expect(p2.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  await expect(p2.getByLabel('Site').getByRole('option', { name: 'Palakollu' })).toHaveCount(1);
  await expect(p2.getByLabel('Site').getByRole('option', { name: 'Bhimavaram' })).toHaveCount(0);
  await expect(p2.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await expect(p2.getByRole('link', { name: 'Devices' })).toHaveCount(0);
  await expect(p2.getByRole('link', { name: 'Add device' })).toHaveCount(0);
  await p2.goto('/manage/users');
  await expect(p2.getByText('You cannot open this page')).toBeVisible();
  await ctx.close();

  // Turn the test account off again.
  await page.getByRole('button', { name: 'Turn off: Test Viewer' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
});

test('sites, audit log, live messages and QR label', async ({ page }, info) => {
  await page.goto('/manage/sites');
  await expect(page.getByRole('list', { name: 'Sites' }).getByRole('heading', { name: 'Bhimavaram', exact: true })).toBeVisible();
  await shot(page, info, 'p2-sites');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole('list', { name: 'Sites' }).getByRole('link', { name: 'Narsapur', exact: true }).click();
  await expect(page.getByLabel('Site', { exact: true }).locator('option:checked')).toHaveText('Narsapur');

  await page.goto('/manage/audit');
  await expect(page.getByRole('heading', { name: 'Audit log' })).toBeVisible();
  await page.getByLabel('Action').selectOption('Device added');
  await expect(page.getByRole('cell', { name: 'Device added', exact: true }).first()).toBeVisible();
  await page.getByLabel('Action').selectOption('');
  await expect(page.getByRole('cell', { name: 'Login', exact: true }).first()).toBeVisible();
  await shot(page, info, 'p2-audit');

  await page.goto('/manage/messages');
  await expect(page.getByRole('cell', { name: /devices\/.+\/telemetry/ }).first()).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: 'Pause' }).click();
  await shot(page, info, 'p2-messages');
  await page.getByRole('button', { name: 'Resume' }).click();

  await page.goto('/');
  await page.goto('/?q=BOREWELL');
  await page.getByRole('link', { name: 'BOREWELL-MOTOR-01' }).first().click();
  await page.getByRole('link', { name: 'QR code' }).click();
  await expect(page.getByRole('img', { name: /QR code for http/ })).toBeVisible();
  await expect(page.locator('.qr-sheet [role=img] svg')).toBeVisible();
  await shot(page, info, 'p2-qr');
});

test('an Admin can start adding a device straight from Fleet overview', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  await page.getByRole('link', { name: 'Add device' }).click();
  await expect(page).toHaveURL(/\/manage\/devices\/new$/);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
