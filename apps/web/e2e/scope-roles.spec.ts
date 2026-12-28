/**
 * Client scope sections 6 and 7: the four roles, the permission page, the user list with search,
 * filters and counts, My profile, and the authenticator-app second step.
 */
import { expect, test, type Page } from '@playwright/test';
import { finishAddUser, shot, totpNow } from './helpers.ts';

test.describe.configure({ mode: 'serial' });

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

test('the roles page shows what each of the four roles may do', async ({ page }, info) => {
  await page.goto('/roles');
  await expect(page.getByRole('heading', { name: 'Roles and permissions' })).toBeVisible();
  const table = page.locator('table.perm-table');
  for (const r of ['Admin', 'Vendor', 'Operator (Worker)', 'Viewer']) await expect(table.getByRole('columnheader', { name: r })).toBeVisible();
  await expect(table.getByRole('row', { name: /Approve requests/ })).toContainText('Yes');
  await expect(table.getByRole('row', { name: /^Create users/ })).toContainText('Vendor or Worker under them');
  await shot(page, info, 'scope-roles');
});

test('users: counts per role, filters, and a Worker tied to a vendor company', async ({ page }, info) => {
  await page.goto('/manage/users');
  await expect(page.getByRole('heading', { name: 'Users & Roles' })).toBeVisible();
  const counts = page.getByRole('group', { name: 'Users in each role' });
  for (const r of ['Admin', 'Vendor', 'Operator (Worker)', 'Viewer']) await expect(counts.getByRole('button', { name: new RegExp(r.replace(/[()]/g, '\\$&')) })).toBeVisible();

  const perm = page.getByRole('table', { name: 'Role permissions' });
  await expect(perm.getByRole('row', { name: /^Generate bills/ }).getByRole('cell')).toHaveText(['All', 'No', 'Assigned', 'No'].map((w) => new RegExp(`${w}$`)));
  await expect(perm.getByRole('row', { name: /^Upload firmware/ }).getByRole('cell').nth(1)).toHaveText(/No$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, 'users-permissions');
  await expect(perm.locator('xpath=ancestor::section').getByRole('link', { name: 'Show all permissions' })).toHaveAttribute('href', '/roles');

  const email = `worker-${info.project.name}-${Date.now().toString(36)}@kgp.test`;
  await page.getByRole('button', { name: 'Add user' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill('Test Worker');
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Phone number').fill('+91 98765 43210');
  await form.getByText('Operator (Worker)', { exact: true }).click();
  await form.getByLabel('Vendor company').fill('AquaSense');
  await form.getByRole('checkbox', { name: 'Bhimavaram', exact: true }).check();
  await shot(page, info, 'scope-user-form');
  await form.getByRole('button', { name: 'Add user' }).click();
  await finishAddUser(page, email);
  await page.getByRole('alertdialog').getByRole('button', { name: 'I have noted it' }).click();

  await page.getByLabel('Search').fill(email);
  const row = page.getByRole('row').filter({ hasText: email });
  await expect(row).toContainText('AquaSense');
  await expect(row).toContainText('+91 98765 43210');
  await expect(row).toContainText('Never');
  await page.getByLabel('Search').fill('');
  await counts.getByRole('button', { name: /Viewer/ }).click();
  await expect(page.getByRole('row').filter({ hasText: email })).toHaveCount(0);
  await shot(page, info, 'scope-users');
  await counts.getByRole('button', { name: /Viewer/ }).click();
  await page.getByRole('button', { name: 'Turn off: Test Worker' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
});

test('second sign-in step: set up on My profile, then asked for at sign-in', async ({ page, browser }, info) => {
  // A fresh person, so the shared test Admin keeps signing in with a password only.
  const email = `twostep-${info.project.name}-${Date.now().toString(36)}@kgp.test`;
  await page.goto('/manage/users');
  await page.getByRole('button', { name: 'Add user' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name').fill('Test Two Step');
  await form.getByLabel('Email').fill(email);
  await form.getByText('Viewer', { exact: true }).click();
  await form.getByLabel('All locations, including ones added later').check();
  await form.getByRole('button', { name: 'Add user' }).click();
  const otp = await finishAddUser(page, email);
  await page.getByRole('alertdialog').getByRole('button', { name: 'I have noted it' }).click();

  const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: page.viewportSize()! });
  const p = await ctx.newPage();
  await p.goto('/login');
  await p.getByLabel('Email').fill(email);
  await p.getByLabel('Password', { exact: true }).fill(otp);
  await p.getByRole('button', { name: 'Sign in' }).click();
  const pw = `two-step-pass-${Date.now()}`;
  await p.getByLabel('Current (one-time) password').fill(otp);
  await p.getByLabel('New password', { exact: true }).fill(pw);
  await p.getByLabel('Type the new password again').fill(pw);
  await p.getByRole('button', { name: /Save/ }).click();
  await expect(p.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();

  // The name in the top bar opens My profile on wider screens; the Menu has it on every screen.
  const who = p.getByRole('link', { name: /^My profile: Test Two Step/ });
  if (await who.isVisible()) await who.click(); else await nav(p, 'My profile');
  await expect(p.getByRole('heading', { name: 'My profile' })).toBeVisible();
  await expect(p.getByText('Off. Signing in needs only your password.')).toBeVisible();
  await p.getByRole('button', { name: 'Set up the second step' }).click();
  await p.getByRole('button', { name: 'Set up the second step' }).click();
  const secret = (await p.locator('.secret-key').innerText()).replace(/\s/g, '');
  await expect(p.locator('.qr-box svg')).toBeVisible();
  await shot(p, info, 'scope-two-step-setup');
  await p.getByLabel('Type the 6-digit code the app now shows.').fill(totpNow(secret));
  await p.getByRole('button', { name: 'Turn on' }).click();
  await expect(p.getByText('On. Signing in also needs the code')).toBeVisible();
  await expect(p.getByText('This browser', { exact: true })).toBeVisible();
  await shot(p, info, 'scope-profile');
  await p.getByRole('button', { name: 'Sign out' }).click();

  await p.goto('/login');
  await p.getByLabel('Email').fill(email);
  await p.getByLabel('Password', { exact: true }).fill(pw);
  await p.getByRole('button', { name: 'Sign in' }).click();
  await expect(p.getByRole('heading', { name: 'Enter the code from your app' })).toBeVisible();
  await p.getByLabel('6-digit code').fill('000000');
  await p.getByRole('button', { name: 'Check code' }).click();
  await expect(p.getByRole('alert')).toContainText('not correct');
  await shot(p, info, 'scope-two-step-code');
  // The setup used this 30-second step; a code may be used once, so use the next one.
  await p.getByLabel('6-digit code').fill(totpNow(secret, 1));
  await p.getByRole('button', { name: 'Check code' }).click();
  await expect(p.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
  await ctx.close();

  await page.reload();
  await page.getByRole('button', { name: 'Turn off: Test Two Step' }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Turn off' }).click();
});
