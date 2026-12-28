/** Choosing the exact location of a new device: tap the map, this phone's position, a paste from Google Maps, or a new place name. */
import { expect, test, type Page } from '@playwright/test';
import { shot } from './helpers.ts';

const at = async (page: Page) => [Number(await page.getByLabel('Latitude').inputValue()), Number(await page.getByLabel('Longitude').inputValue())] as const;
const near = async (page: Page, lat: number, lng: number, by = 0.02) => { const [a, b] = await at(page); expect(Math.abs(a - lat)).toBeLessThan(by); expect(Math.abs(b - lng)).toBeLessThan(by); };

test('the exact location: map, current position, Google Maps, and removing the pin', async ({ page, context }, info) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 16.517012, longitude: 81.734056, accuracy: 6 });
  await page.goto('/manage/devices/new');
  const map = page.getByRole('region', { name: 'Map to choose the exact location' });
  const pin = map.locator('.place-pin');
  await expect(map).toBeVisible();
  await expect(pin).toHaveCount(0);

  // tap the map: the pin stands where it was tapped
  await map.scrollIntoViewIfNeeded();
  const box = (await map.boundingBox())!;
  await map.click({ position: { x: box.width / 2 + 40, y: box.height / 2 + 30 } });
  await expect(pin).toHaveCount(1);
  await near(page, 16.5449, 81.5212);
  const p = (await pin.boundingBox())!;
  const seen = (await map.boundingBox())!;
  expect(Math.abs(p.x + p.width / 2 - (seen.x + seen.width / 2 + 40))).toBeLessThan(4);
  // drag it a little further
  const before = await at(page);
  await page.mouse.move(p.x + p.width / 2, p.y + 20); await page.mouse.down(); await page.mouse.move(p.x + p.width / 2 + 50, p.y - 30, { steps: 6 }); await page.mouse.up();
  await expect.poll(async () => (await at(page))[1]).toBeGreaterThan(before[1]);
  expect((await at(page))[0]).toBeGreaterThan(before[0]);

  // where I stand now
  await page.getByRole('button', { name: 'Use my current location' }).click();
  await expect(page.getByText('Found, to within 6 metres.')).toBeVisible();
  expect(await at(page)).toEqual([16.517012, 81.734056]);
  await expect(pin).toBeInViewport();
  await page.waitForTimeout(1500);
  await shot(page, info, 'scope-place');

  // pasted from Google Maps
  const paste = page.getByLabel('Paste from Google Maps');
  await paste.fill('https://maps.app.goo.gl/AbC123');
  await expect(page.getByText('This short link does not contain the position.')).toBeVisible();
  await paste.fill('https://www.google.com/maps/place/X/@16.1,81.1,15z/data=!8m2!3d16.5449!4d81.5212');
  await expect(page.getByText('Position taken.')).toBeVisible();
  expect(await at(page)).toEqual([16.5449, 81.5212]);
  await page.getByRole('button', { name: 'Remove the pin' }).click();
  await expect(pin).toHaveCount(0);
  await expect(page.getByLabel('Latitude')).toHaveValue('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test('a refused position says what to do', async ({ page }) => {
  await page.addInitScript(() => { navigator.geolocation.getCurrentPosition = (_ok, bad) => bad?.({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: '' } as GeolocationPositionError); });
  await page.goto('/manage/devices/new');
  await page.getByRole('button', { name: 'Use my current location' }).click();
  await expect(page.getByText('Your browser did not allow the position.')).toBeVisible();
});

test('a location that is not in the list is added in the form', async ({ page }, info) => {
  const name = `E2E place ${info.project.name} ${Date.now().toString(36)}`;
  await page.goto('/manage/devices/new');
  await page.getByLabel('Paste from Google Maps').fill('16.4901, 81.6502');
  await page.getByLabel('Site', { exact: true }).selectOption({ label: '+ Add a new location' });
  await page.getByRole('button', { name: 'Add device' }).click();
  await expect(page.getByText('Save the new location first, or choose one from the list.')).toBeVisible();
  await page.getByLabel('Name of the new location').fill(name);
  await page.getByRole('button', { name: 'Save location' }).click();
  await expect(page.getByLabel('Site', { exact: true }).locator('option:checked')).toHaveText(name);
  const { sites } = await (await page.request.get('/api/manage/sites')).json() as { sites: { id: string; name: string; lat?: number; lng?: number }[] };
  const site = sites.find((s) => s.name === name)!;
  expect([site.lat, site.lng]).toEqual([16.4901, 81.6502]);
  // tidy up through the page itself
  await page.goto('/manage/sites');
  await page.waitForTimeout(500);
  await shot(page, info, 'scope-sites-empty');
  await page.getByRole('button', { name: `Remove ${name}` }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText(`${name}: removed.`)).toBeVisible();
});

test('the device page shows the exact place: its own GPS, the place set for it, or that only the area is known', async ({ page }, info) => {
  const { sites } = await (await page.request.get('/api/network')).json() as { sites: { stops: { id: string; typeKey: string; place?: string; simulated: boolean }[] }[] };
  const devices = sites.flatMap((x) => x.stops);
  const van = devices.find((d) => d.typeKey === 'gps_tracker' && d.simulated)!;
  const map = page.getByRole('region', { name: 'Map of the exact location' });
  await page.goto(`/devices/${van.id}`);
  await expect(page.getByText(/^(From|The last position from) the device's own GPS, /)).toBeVisible();
  await expect(map.locator('.place-pin')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', /query=16\.\d+,81\.\d+$/);
  await map.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await shot(page, info, 'scope-place-device');
  // it only shows: a tap does not move the pin
  const before = await page.getByRole('link', { name: 'Open in Google Maps' }).getAttribute('href');
  await map.click({ position: { x: 90, y: 200 } });
  if ((await page.getByRole('link', { name: 'Open in Google Maps' }).getAttribute('href')) !== before) await expect(page.getByText(/own GPS/)).toBeVisible();

  const set = devices.find((d) => d.place === 'chosen')!;
  await page.goto(`/devices/${set.id}`);
  await expect(page.getByText('As set for this device')).toBeVisible();
  await page.getByRole('link', { name: 'Change location' }).click();
  await expect(page.getByLabel('Latitude')).not.toHaveValue('');

  await page.route(`**/api/devices/${set.id}`, async (r) => { const res = await r.fetch(); const j = await res.json(); j.device.place = 'site'; await r.fulfill({ response: res, json: j }); });
  await page.goto(`/devices/${set.id}`);
  await expect(page.getByText('Only the area is known:')).toBeVisible();
  await expect(map).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Set the exact location' })).toBeVisible();
});
