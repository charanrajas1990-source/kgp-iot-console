/**
 * Client scope section 1 (devices): password and reason to add, delete a device with no data,
 * Excel and CSV import with an error report, export, mode filter, device information and the
 * starter code download.
 */
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { approve, confirmWith, shot } from './helpers.ts';

const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.describe.configure({ mode: 'serial' });


test('add a device with a map position, then delete it while it has no data', async ({ page }, info) => {
  const name = `E2E-BIN-${info.project.name.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
  await page.goto('/manage/devices/new');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Device type').selectOption({ label: 'Smart Dustbin' });
  await page.getByLabel('Site').selectOption({ label: 'Palakollu' });
  await page.getByLabel('Latitude').fill('16.5170');
  await page.getByLabel('Longitude').fill('81.7340');
  await page.getByRole('button', { name: 'Add device' }).click();
  // (A wrong password is tested in the API tests: here it would lock the shared test account.)
  await expect(page.getByRole('alertdialog')).toContainText('Its readings must arrive on');
  await shot(page, info, 'scope-add-confirm');
  await confirmWith(page, 'New bin at the bus stand', 'Add device');
  await approve(page);
  // Its code comes at once (client scope 1.3): made for this device, with the steps to connect it.
  await page.getByRole('link', { name: 'Open the device and get its code' }).click();
  await expect(page.getByRole('heading', { name: 'Connect this device' })).toBeVisible();
  await noSideScroll(page);
  await shot(page, info, 'scope-connect-device');
  // Later it waits closed at the bottom of the page, and opens with a click.
  const own = page.url().split('#')[0]!;
  await page.goto('/'); await page.goto(own);
  const box = page.locator('details#connect');
  await expect(box).toBeVisible();
  expect(await box.evaluate((e) => e === e.parentElement!.lastElementChild && !(e as HTMLDetailsElement).open)).toBe(true);
  await expect(page.getByRole('button', { name: 'Download the code (.ino)' })).toBeHidden();
  await shot(page, info, 'scope-connect-closed');
  await box.locator('summary').click();
  const code = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the code (.ino)' }).click();
  const file = await code;
  expect(file.suggestedFilename()).toBe(`${name.toLowerCase()}.ino`);
  const text = readFileSync((await file.path())!, 'utf8');
  expect(text).toContain(`ID     : ${name.toLowerCase()}`);
  expect(text).toMatch(/WIFI_NAME|APN/);
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill(name);
  const row = page.getByRole('row').filter({ hasText: name });
  await expect(row).toContainText('Waiting for first data');
  await row.getByRole('button', { name: `Delete: ${name}` }).click();
  await expect(page.getByRole('alertdialog')).toContainText('becomes free');
  await confirmWith(page, 'Wrong ID typed', 'Delete');
  await approve(page);
  await page.goto('/manage/devices');
  await page.getByLabel('Search').fill(name);
  await expect(page.getByText('No devices match')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(0);
});

test('import from CSV: errors are listed and downloadable, a clean file imports after the password', async ({ page }, info) => {
  const tag = `${info.project.name.replace(/\W/g, '')}${Date.now().toString(36)}`.toUpperCase();
  await page.goto('/manage/devices/import');
  const header = 'Name,Device ID,Type,Location,Connectivity,Vendor,Latitude,Longitude,Interval (seconds),Command format,Can reboot';
  const bad = `${header}\nIMP-${tag}-A,,Smart Dustbin,Bhimavaram,LTE,,,,60,json,Yes\nIMP-${tag}-B,,Toaster,Nowhere,WiFi,,,,60,json,No\n`;
  await page.getByLabel('Excel (.xlsx) or CSV file').setInputFiles({ name: 'devices.csv', mimeType: 'text/csv', buffer: Buffer.from(bad) });
  await expect(page.getByText('1 of 2 rows need fixing')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: `IMP-${tag}-B` })).toContainText('Choose a device type');
  const report = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download the rows with errors' }).click();
  expect((await report).suggestedFilename()).toMatch(/kgp-import-errors-devices\.xlsx/);
  await shot(page, info, 'scope-import-errors');

  const good = `${header}\nIMP-${tag}-A,,Smart Dustbin,Bhimavaram,LTE,,16.55,81.52,60,json,Yes\nIMP-${tag}-B,,tank,Palakollu,WiFi,AquaSense,,,120,json,No\n`;
  await page.getByLabel('Excel (.xlsx) or CSV file').setInputFiles({ name: 'devices-fixed.csv', mimeType: 'text/csv', buffer: Buffer.from(good) });
  await expect(page.getByText('All 2 rows are correct.')).toBeVisible();
  await page.getByRole('button', { name: 'Import 2 devices' }).click();
  await confirmWith(page, 'Bulk add for the review', 'Import 2 devices');
  await approve(page);
  await expect(page.getByText('2 devices were added.')).toBeVisible();
});

test('templates and exports download as Excel and CSV', async ({ page }) => {
  await page.goto('/manage/devices/import');
  let dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Template (Excel)' }).click();
  expect((await dl).suggestedFilename()).toBe('kgp-devices-template.xlsx');
  await page.goto('/manage/devices');
  dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  const csv = await dl;
  expect(csv.suggestedFilename()).toMatch(/^kgp-devices-\d{4}-\d{2}-\d{2}\.csv$/);
  const text = (await (await csv.createReadStream()).toArray()).join('');
  expect(text).toContain('Name,Device ID,Type,Location,Connectivity');
  expect(text).toContain('OHSS-OVERHEAD-TANK');
});

test('device list filters by mode and connectivity, and shows the mode', async ({ page }, info) => {
  await page.goto('/manage/devices');
  await page.getByLabel('Mode').selectOption({ label: 'Auto' });
  await page.getByLabel('Connectivity').selectOption({ label: 'LTE' });
  const rows = page.locator('table.ltable tbody tr');
  await expect(rows.first()).toBeVisible();
  for (const r of await rows.all()) { await expect(r).toContainText('Auto'); await expect(r).toContainText('LTE'); }
  await shot(page, info, 'scope-device-filters');
});

test('device page: mode, device information, one-hour chart and the starter code', async ({ page }, info) => {
  await page.goto('/?q=GUNUPUDI');
  await page.getByRole('link', { name: /Details: GUNUPUDI-STREET-LIGHT/ }).first().click();
  await expect(page.getByRole('heading', { name: 'GUNUPUDI-STREET-LIGHT' })).toBeVisible();
  await expect(page.locator('.hero-type')).toContainText(/Auto|Manual/);
  const infoPanel = page.getByRole('region', { name: 'Device information' });
  await expect(infoPanel).toContainText('gunupudi-street-light');
  await expect(infoPanel).toContainText('Signify');
  await page.getByRole('tab', { name: 'Visual data' }).click();
  await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Hour', exact: true }).click();
  const dl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Starter code (.ino)' }).click();
  const file = await dl;
  expect(file.suggestedFilename()).toBe('gunupudi-street-light.ino');
  const code = (await (await file.createReadStream()).toArray()).join('');
  expect(code).toContain('const char* DEVICE_ID   = "gunupudi-street-light";');
  expect(code).toContain('WIFI_PASSWORD = "";');
  await shot(page, info, 'scope-device-page');
});
