import { expect, test } from '@playwright/test';
import { testUser } from './helpers.ts';

test('connection password: made with a reason, shown once, not kept on screen', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('header.topbar').waitFor();
  const id = await page.evaluate(async () => (await (await fetch('/api/manage/devices')).json()).devices[0].id as string);
  await page.goto(`/devices/${id}`);
  await page.getByRole('button', { name: 'Connection password' }).click();
  const ask = page.getByRole('alertdialog');
  await ask.getByLabel('Your password').fill(testUser().password);
  await ask.getByLabel('Reason').fill('New board fitted');
  await ask.getByRole('button', { name: /Make password|Replace password/ }).click();
  const made = page.getByRole('dialog', { name: 'Password for this device' });
  await expect(made).toBeVisible();
  const secret = (await made.locator('dd').last().textContent())!;
  expect(secret).toMatch(/^[\w-]{32,}$/);
  const w = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(w).toBeLessThanOrEqual(0);
  if (process.env.SP) {
    await made.locator('dd').last().evaluate((e) => { e.textContent = 'EXAMPLE-ONLY-NOT-A-REAL-PASSWORD-00'; });
    await page.screenshot({ path: `${process.env.SP}/conn2-${info.project.name}.png` });
  }
  await made.getByRole('button', { name: 'Done' }).click();
  await expect(made).toBeHidden();
  expect(await page.content()).not.toContain(secret);
  await page.getByRole('button', { name: 'Connection password' }).click();
  await expect(ask.getByText(/A password was made on/)).toBeVisible();
});

test('connection password: an Admin can type their own', async ({ page }, info) => {
  await page.goto('/');
  await page.locator('header.topbar').waitFor();
  const id = await page.evaluate(async () => (await (await fetch('/api/manage/devices')).json()).devices[1].id as string);
  await page.goto(`/devices/${id}`);
  await page.getByRole('button', { name: 'Connection password' }).click();
  const ask = page.getByRole('alertdialog');
  await expect(ask.getByRole('radio', { name: /^Make a strong one/ })).toBeChecked();
  await ask.getByRole('radio', { name: 'Type my own' }).check();
  await ask.getByLabel('Reason').fill('Client wants this one');
  await ask.getByLabel('Your password').fill(testUser().password);
  const field = ask.getByRole('textbox', { name: 'Password for the device' });
  await field.fill('short1');
  const go = ask.getByRole('button', { name: /Use this password|Replace password/ });
  await go.click();
  await expect(ask.getByText('Use at least 10 characters for the device password.')).toBeVisible();
  await ask.getByRole('button', { name: 'Show' }).click();
  await field.fill('Example-Pump-77');
  await page.screenshot({ path: `screenshots/own-password-${info.project.name}.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await ask.getByLabel('Your password').fill(testUser().password);
  await go.click();
  const made = page.getByRole('dialog', { name: 'Password for this device' });
  await expect(made.locator('dd').last()).toHaveText('Example-Pump-77');
  await made.getByRole('button', { name: 'Done' }).click();
  expect(await page.content()).not.toContain('Example-Pump-77');
});
