/** A photo of a device: chosen in its form, made small, shown on its card and page, large on a press, and taken away. */
import { expect, test, type Page } from '@playwright/test';
import { shot } from './helpers.ts';

/** A big test picture, made by the browser itself. */
const picture = async (page: Page) => Buffer.from(await page.evaluate(() => {
  const c = document.createElement('canvas'); c.width = 3000; c.height = 2000;
  const g = c.getContext('2d')!;
  const sky = g.createLinearGradient(0, 0, 0, 2000); sky.addColorStop(0, '#7db4e6'); sky.addColorStop(1, '#e8dcc0');
  g.fillStyle = sky; g.fillRect(0, 0, 3000, 2000); g.fillStyle = '#8a8f98'; g.fillRect(1100, 500, 800, 1300);
  return c.toDataURL('image/png').split(',')[1]!;
}), 'base64');

test('add, see, open large and remove the photo of a device', async ({ page }, info) => {
  await page.goto('/?q=OHSS');
  await page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK' }).first().click();
  await page.getByRole('link', { name: 'Add photo' }).click();
  const field = page.getByRole('group', { name: 'Photo of the device' });
  await expect(field.getByRole('button', { name: 'Choose or take a photo' })).toBeInViewport();
  await expect(field.getByRole('button', { name: 'Choose or take a photo' })).toBeFocused();
  const input = field.locator('input[type=file]');
  await input.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a picture') });
  await expect(field.getByRole('alert')).toContainText('could not be read as a picture');

  await input.setInputFiles({ name: 'tank.png', mimeType: 'image/png', buffer: await picture(page) });
  await expect(field.getByRole('img', { name: 'The chosen photo' })).toBeVisible();
  await expect(field.getByRole('alert')).toHaveCount(0);
  await field.scrollIntoViewIfNeeded();
  await shot(page, info, 'scope-photo-form');
  const sent = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/photo'));
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  expect((await sent).postData()!.length).toBeLessThan(400_000);
  await expect(page).toHaveURL(/\/manage\/devices$/);

  try {
    await page.goto('/?q=OHSS');
    const pic = page.locator('.dcard .dev-pic');
    await expect.poll(() => pic.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(200);
    await shot(page, info, 'scope-photo-card');
    await page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK' }).first().click();
    await expect(page.getByRole('button', { name: /^Show the photo of/ })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Add photo' })).toHaveCount(0);
    await shot(page, info, 'scope-photo-page');
    await page.getByRole('button', { name: /^Show the photo of/ }).click();
    const large = page.getByRole('img', { name: 'Photo of OHSS-OVERHEAD-TANK' });
    await expect.poll(() => large.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1280);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await shot(page, info, 'scope-photo-large');
    await page.getByRole('button', { name: 'Close' }).click();
  } finally {
    await page.goto('/?q=OHSS');
    await page.getByRole('link', { name: 'OHSS-OVERHEAD-TANK' }).first().click();
    await page.getByRole('link', { name: 'Edit device' }).click();
    await page.getByRole('button', { name: 'Remove the photo' }).click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/manage\/devices$/);
  }
  await page.goto('/?q=OHSS');
  await expect(page.locator('.dcard .pic').first()).toBeVisible();
  await expect(page.locator('.dcard .dev-pic')).toHaveCount(0);
});
