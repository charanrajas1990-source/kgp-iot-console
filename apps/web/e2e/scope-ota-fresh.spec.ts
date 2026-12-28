/** After an upload the device boxes must show the new version at once, without a reload and with no update running. */
import { expect, test } from '@playwright/test';

test('a new version in the library reaches the device boxes without a reload', async ({ page }) => {
  let uploaded = false, asked = 0;
  await page.route('**/api/network', async (r) => {
    const res = await r.fetch(); const j = await res.json(); asked++;
    for (const s of j.sites) for (const d of s.stops) if (d.typeKey === 'motor') { d.info = { firmware: '1.0.0', latest: uploaded ? '9.9.9' : '1.0.0', ...(uploaded ? { updateTo: '9.9.9' } : {}) }; } else if (d.info) delete d.info.updateStage;
    await r.fulfill({ response: res, json: j });
  });
  const f = (version: string, latest: boolean) => ({ id: `motor-${version}`, typeKey: 'motor', version, latest, notes: 'Test', fileName: 'a.bin', size: 1, sha256: 'a'.repeat(64), chip: 'ESP32', uploadedById: 'u', uploadedByName: 'Test', uploadedAt: new Date().toISOString() });
  await page.route('**/api/firmware', async (r) => {
    if (r.request().method() === 'POST') uploaded = true;
    await r.fulfill({ status: 200, json: { firmware: uploaded ? [f('9.9.9', true), f('1.0.0', false)] : [f('1.0.0', true)] } });
  });
  await page.goto('/updates');
  const motor = page.getByRole('region', { name: 'Devices and their versions' }).getByRole('listitem').filter({ hasText: 'BOREWELL-MOTOR-01' });
  await expect(motor).toContainText('Up to date');
  await page.waitForTimeout(3500);
  const before = asked;
  await page.getByLabel('Type', { exact: true }).selectOption({ label: 'Motor Controller' });
  await page.getByLabel('Version', { exact: true }).fill('9.9.9');
  await page.getByLabel('What changed').fill('Test');
  await page.getByLabel('Firmware file (.bin)').setInputFiles({ name: 'a.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
  await page.getByRole('button', { name: 'Upload', exact: true }).click();
  await expect(motor).toContainText('Update available');
  expect(asked).toBe(before + 1);
});
