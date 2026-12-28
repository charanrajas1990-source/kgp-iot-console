/** Client scope sections 2 and 8: firmware library, an update sent after a second Admin agrees, and the notice bell. */
import { expect, test, type Page } from '@playwright/test';
import { firmwareFile } from '../../api/test/firmware-file.ts';
import { approver, confirmWith, shot, testUser } from './helpers.ts';

test.describe.configure({ mode: 'serial' });
async function noSideScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

test('firmware: upload, ask to send, approve from the bell, follow it to "Updated"', async ({ page, browser }, info) => {
  test.setTimeout(120_000);
  const version = `2.${Math.floor(Date.now() / 60_000) % 1000}.${Math.floor(Date.now() / 100) % 600}`;
  await page.goto('/updates');
  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Motor Controller' });
  await page.getByLabel('Version', { exact: true }).fill(version);
  await page.getByLabel('What changed').fill('Test version');
  await page.getByLabel('Firmware file (.bin)').setInputFiles({ name: 'wrong.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('not firmware') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText('This is not a firmware file for an ESP32.')).toBeVisible();
  await page.getByLabel('Firmware file (.bin)').setInputFiles({ name: 'motor.ino.bin', mimeType: 'application/octet-stream', buffer: firmwareFile(version, { size: 700_000 }) });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(page.getByText(`Version ${version} was checked and saved.`)).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, 'scope-updates');

  // the client's prototype: every device with a label and Push, and one button for all that can be updated
  const motor = page.getByRole('region', { name: 'Devices and their versions' }).getByRole('listitem').filter({ hasText: 'BOREWELL-MOTOR-01' });
  await expect(motor).toContainText('Update available');
  await expect(motor.getByRole('link', { name: /^Update BOREWELL-MOTOR-01 to/ })).toBeVisible();
  const asked: { firmwareId: string; target: { deviceIds: string[] } }[] = [];
  await page.route('**/api/updates', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); asked.push(r.request().postDataJSON()); await r.fulfill({ status: 201, json: { approval: { id: 'apr_test' } } }); });
  await page.getByRole('button', { name: 'Push update to all eligible' }).click();
  const all = page.getByRole('alertdialog');
  await expect(all.getByText('Motor Controller')).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, 'scope-push-all');
  await all.getByLabel('Reason').fill('New version for all');
  await all.getByLabel('Your password').fill(testUser().password);
  await all.getByRole('button', { name: /^Push to devices/ }).click();
  await expect(page.getByText(/^Requests sent for approval: 1/)).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.firmwareId).toMatch(/^motor/);
  expect(asked[0]!.target.deviceIds.length).toBeGreaterThan(0);
  await page.unroute('**/api/updates');

  await page.getByRole('link', { name: `Send Motor Controller ${version} to devices` }).click();
  await page.getByRole('checkbox', { name: /BOREWELL-MOTOR-01/ }).check();
  await noSideScroll(page);
  await shot(page, info, 'scope-update-choose');
  await page.getByRole('button', { name: 'Send to devices (1)' }).click();
  const reason = `E2E update ${version}`;
  await confirmWith(page, reason, 'Send to devices');
  await expect(page.getByText('Sent for approval. Nothing has happened yet.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve' })).toHaveCount(0); // not one's own

  const ctx = await browser.newContext({ storageState: approver.state, viewport: page.viewportSize()! });
  const p = await ctx.newPage();
  await p.goto('/');
  await p.getByRole('button', { name: /^Notices: \d+ new/ }).click();
  await shot(p, info, 'scope-bell');
  await p.getByRole('region', { name: 'Notices' }).getByRole('link', { name: new RegExp(version.replace(/\./g, '\\.')) }).click();
  await expect(p.getByText(reason)).toBeVisible();
  await expect(p.getByText('BOREWELL-MOTOR-01 (')).toBeVisible();
  await noSideScroll(p);
  await shot(p, info, 'scope-approval');
  await p.getByRole('button', { name: 'Approve' }).click();
  await p.getByRole('alertdialog').getByLabel('Your password').fill(testUser().approver.password);
  await p.getByRole('alertdialog').getByRole('button', { name: 'Approve' }).click();
  await expect(p.getByText('The update started on 1 device.')).toBeVisible();
  await p.getByRole('link', { name: 'Open the update' }).click();
  const row = p.getByRole('row').filter({ hasText: 'BOREWELL-MOTOR-01' });
  await expect(row).toContainText(/Downloading|Installing/, { timeout: 15_000 });
  await shot(p, info, 'scope-update-running');
  // the client's prototype: progress beside each device's version
  const list = await ctx.newPage();
  await list.goto('/updates');
  await expect(list.getByRole('heading', { name: 'OTA firmware updates' })).toBeVisible();
  await expect(list.getByRole('progressbar', { name: /BOREWELL-MOTOR-01/ })).toBeVisible();
  await noSideScroll(list);
  await shot(list, info, 'scope-updates-progress');
  await list.close();
  await expect(row).toContainText('Updated', { timeout: 40_000 });
  await ctx.close();

  // the person who asked is told by the bell, and the device page shows the version
  await page.goto('/');
  await page.getByRole('button', { name: /^Notices: \d+ new/ }).click();
  await expect(page.getByRole('region', { name: 'Notices' }).getByRole('heading', { name: 'Your requests' })).toBeVisible();
  await page.goto('/');
  await page.goto('/?q=BOREWELL');
  await page.getByRole('link', { name: 'BOREWELL-MOTOR-01' }).first().click();
  await expect(page.getByRole('region', { name: 'Device information' })).toContainText(version);
  await page.getByRole('tab', { name: 'Logs' }).click();
  const said = page.getByRole('region', { name: 'Messages from the device' });
  await expect(said).toContainText('"stage"');
  await said.scrollIntoViewIfNeeded();
  await noSideScroll(page);
  await shot(page, info, 'scope-device-messages');
});

test('a rejected request says why and nothing happens', async ({ page, browser }, info) => {
  const name = `E2E-NO-${info.project.name.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  await page.goto('/manage/devices/new');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Device type').selectOption({ label: 'Smart Dustbin' });
  await page.getByLabel('Site').selectOption({ label: 'Palakollu' });
  await page.getByRole('button', { name: 'Add device' }).click();
  await confirmWith(page, 'One more bin', 'Add device');
  await expect(page).toHaveURL(/\/approvals\/apr_/);
  const ctx = await browser.newContext({ storageState: approver.state, viewport: page.viewportSize()! });
  const p = await ctx.newPage();
  await p.goto('/approvals');
  await noSideScroll(p);
  await shot(p, info, 'scope-approvals');
  await p.getByRole('link', { name: `Add ${name}` }).click();
  await p.getByRole('button', { name: 'Reject' }).click();
  await p.getByRole('alertdialog').getByRole('textbox').fill('There is a bin already');
  await p.getByRole('alertdialog').getByRole('button', { name: 'Reject' }).click();
  await expect(p.getByText('Rejected by Test Approver')).toBeVisible();
  await ctx.close();
  await page.reload();
  await expect(page.getByText('There is a bin already')).toBeVisible();
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill(name);
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
});
