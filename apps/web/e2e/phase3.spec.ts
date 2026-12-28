import { expect, test, type Page } from '@playwright/test';
import { scenario, shot, testUser } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

const ids = {
  motor: 'dev_7ad38370fa', // BOREWELL-MOTOR-01, JSON commands with replies (development data)
  legacyLight: 'dev_5cce00e508', // PALAKOLLU-STREET-LIGHT, plain ON/OFF like the client's firmware
  jsonLight: 'dev_c19a7e6fe6', // GUNUPUDI-STREET-LIGHT, JSON
};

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

/** Opens the device, waits for its controls, and returns the first command button that can be pressed. */
async function firstAction(page: Page, deviceId: string) {
  await page.goto(`/devices/${deviceId}`);
  const group = page.getByRole('group', { name: 'Control' });
  await expect(group).toBeVisible();
  const enabled = group.locator('button:not([disabled])').filter({ hasNotText: /reboot/i });
  await expect(enabled.first()).toBeVisible({ timeout: 20_000 }); // online and not busy
  return enabled.first();
}

async function send(page: Page, strong: boolean) {
  const dialog = page.getByRole(strong ? 'alertdialog' : 'dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^Send/ }).click();
  await expect(dialog.getByRole('alert')).toContainText('Write a short reason');
  await dialog.getByLabel('Reason').fill('E2E test of the control panel');
  await dialog.getByLabel('Your password').fill(testUser().password);
  if (strong) await dialog.getByLabel('I have checked that it is safe to do this now.').check();
  return dialog;
}

test('control: a motor command shows Confirmed only after the device replies', async ({ page }, info) => {
  await scenario('borewell-motor-01', 'normal');
  const button = await firstAction(page, ids.motor);
  const label = (await button.textContent())!.trim();
  await button.click();
  const dialog = await send(page, true);
  await expect(dialog).toContainText('Make sure nobody is working on it');
  await shot(page, info, 'p3-send-dialog');
  await dialog.getByRole('button', { name: `Send “${label}”` }).click();
  const status = page.locator('.cmd-status');
  await expect(status).toContainText('Confirmed by device', { timeout: 12_000 });
  await expect(page.getByRole('table', { name: 'Command history' })).toContainText('E2E test of the control panel');
  await shot(page, info, 'p3-device-confirmed');
});

test('control: legacy firmware says "Sent, not confirmed" and has no Auto', async ({ page }, info) => {
  const button = await firstAction(page, ids.legacyLight);
  await expect(page.getByText('never replies, so the console cannot confirm')).toBeVisible();
  const auto = page.getByRole('group', { name: 'Control' }).getByRole('button', { name: /auto/i });
  if (await auto.count()) await expect(auto).toBeDisabled();
  await button.click();
  const dialog = await send(page, false);
  await dialog.getByRole('button', { name: /^Send/ }).click();
  await expect(page.locator('.cmd-status')).toContainText('Sent, not confirmed');
  await shot(page, info, 'p3-legacy');
});

test('control: a silent device shows No reply after 10 seconds, and the command is never sent again', async ({ page }, info) => {
  await scenario('gunupudi-street-light', 'ignore-commands');
  try {
    const button = await firstAction(page, ids.jsonLight);
    await button.click();
    const dialog = await send(page, false);
    await dialog.getByRole('button', { name: /^Send/ }).click();
    const status = page.locator('.cmd-status');
    await expect(status).toContainText('Waiting for device');
    // A second command is blocked while one is open.
    await expect(page.getByRole('group', { name: 'Control' }).locator('button:not([disabled])')).toHaveCount(0);
    await expect(status).toContainText('No reply', { timeout: 16_000 });
    await shot(page, info, 'p3-no-reply');
  } finally {
    await scenario('gunupudi-street-light', 'normal');
  }
});

test('alerts: an out-of-range tank raises an alert that is acknowledged with a note', async ({ page }, info) => {
  await scenario('ohss-overhead-tank', 'alert');
  try {
    await page.goto('/');
    await nav(page, 'Alerts');
    await expect(page.getByRole('heading', { name: 'Alerts', level: 1 })).toBeVisible();
    // A new alert opens within one report. After it ends, the 15-minute quiet time stops another one,
    // so a later run finds the earlier alert in the 30-day list instead.
    await page.getByRole('button', { name: /Last 30 days/ }).click();
    const row = page.getByRole('row').filter({ hasText: 'OHSS-OVERHEAD-TANK' }).first();
    await expect(row).toBeVisible({ timeout: 20_000 });
    await shot(page, info, 'p3-alerts');
    const ack = row.getByRole('button', { name: /Acknowledge/ });
    if (await ack.count()) {
      await ack.click();
      const dialog = page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(dialog.getByRole('alert')).toContainText('Write a short note');
      await dialog.getByLabel('Note').fill('E2E: inlet valve checked');
      await dialog.getByRole('button', { name: 'Acknowledge' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Alert acknowledged' })).toBeVisible();
    }
    await expect(page.getByRole('row').filter({ hasText: 'OHSS-OVERHEAD-TANK' }).first()).toContainText('Acknowledged by');
  } finally {
    await scenario('ohss-overhead-tank', 'normal');
  }
});

test('alert limits, settings and the development outbox', async ({ page }, info) => {
  await page.goto('/alerts/rules');
  await expect(page.getByRole('heading', { name: 'Alert limits', level: 1 })).toBeVisible();
  const tankRow = page.getByRole('row').filter({ hasText: 'Tank Level Indicator' });
  await tankRow.getByRole('button', { name: /Edit/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Delay (seconds)')).toBeVisible();
  await shot(page, info, 'p3-rule-dialog');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await shot(page, info, 'p3-rules');

  await page.goto('/');
  await nav(page, 'Settings');
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(page.getByText('Development outbox (not delivered)')).toBeVisible();
  await page.getByRole('button', { name: 'Send a test email to me' }).click();
  await expect(page.getByRole('status').filter({ hasText: /Saved in the development outbox/ })).toBeVisible();
  await shot(page, info, 'p3-settings');
  await page.getByRole('link', { name: 'Open the development outbox' }).click();
  await expect(page.getByRole('heading', { name: 'Development email outbox' })).toBeVisible();
  await shot(page, info, 'p3-outbox');
});

test('forgotten password: the sign-in page offers a reset link by email', async ({ browser }, info) => {
  const ctx = await browser.newContext({ ...info.project.use, storageState: undefined });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.getByRole('link', { name: 'Forgot your password?' }).click();
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await page.getByLabel('Email').fill('nobody@example.test');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('If an account uses nobody@example.test');
  await shot(page, info, 'p3-forgot');
  await page.goto('/reset-password');
  await expect(page.getByRole('alert')).toContainText('This link is not complete');
  await ctx.close();
});
