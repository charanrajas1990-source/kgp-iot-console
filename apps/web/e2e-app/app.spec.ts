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

  // A device with its own GPS shows its exact place.
  await page.getByLabel('Search name or location').fill('van-gps');
  await button(page, /van-gps.*Online/i).first().click();
  await expect(page.getByText(/^From the device's own GPS, /)).toBeVisible();
  await page.getByLabel(/^Map with the place of /).scrollIntoViewIfNeeded();
  await expect(button(page, 'Open in Google Maps')).toBeVisible();
  await page.waitForTimeout(1500);
  await shot(page, '5b-place');
  await page.getByLabel(/back/i).filter({ visible: true }).first().click();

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

/** Puts the motor back on an older version from the library, through the server, so that an update is waiting for it. */
async function motorOnOldVersion(page: Page): Promise<string> {
  const u = testUser();
  const browser = page.context().browser()!;
  const as = async (who: { email: string; password: string }) => {
    const ctx = await browser.newContext({ baseURL: 'http://localhost:8090' });
    const me = await (await ctx.request.post('/api/auth/login', { data: { email: who.email, password: who.password } })).json() as { csrfToken: string };
    return { ctx, get: async (path: string) => (await ctx.request.get(`/api${path}`)).json(), post: async (path: string, data: object) => { const r = await ctx.request.post(`/api${path}`, { data, headers: { 'x-csrf-token': me.csrfToken } }); expect(r.ok(), await r.text()).toBe(true); return r.json(); } };
  };
  const admin = await as(u), second = await as(u.approver);
  const motor = async () => (await admin.get('/network')).sites.flatMap((s: { stops: { name: string }[] }) => s.stops).find((d: { name: string }) => d.name === 'BOREWELL-MOTOR-01');
  let m = await motor();
  if (!m.info?.updateTo) {
    const old = (await admin.get('/firmware')).firmware.find((f: { typeKey: string; latest: boolean }) => f.typeKey === m.typeKey && !f.latest);
    expect(old, 'the library needs two motor versions: run e2e/scope-updates.spec.ts first').toBeTruthy();
    const r = await admin.post('/updates', { firmwareId: old.id, target: { deviceIds: [m.id] }, waitMin: 15, confirm: { password: u.password, reason: 'Back to an older version' } });
    await second.post(`/approvals/${r.approval.id}/approve`, { password: u.approver.password });
    await expect.poll(async () => { m = await motor(); return Boolean(m.info?.updateTo && !m.info.updateStage); }, { timeout: 60_000, intervals: [2000] }).toBe(true);
  }
  await admin.ctx.close(); await second.ctx.close();
  return m.info.latest;
}

test('OTA Updates: see every version, push to one device, a second Admin approves, follow it to "Updated"', async ({ page, browser }) => {
  test.setTimeout(200_000);
  const u = testUser();
  const latest = await motorOnOldVersion(page);
  const problems: string[] = [];
  const signIn = async (p: Page, who: { email: string; password: string }) => {
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto('/');
    await p.getByLabel('Email').fill(who.email);
    await p.getByLabel('Password', { exact: true }).fill(who.password);
    await button(p, 'Sign in').click();
    await p.getByRole('tab', { name: /More/ }).click();
  };
  await signIn(page, u);
  await button(page, 'OTA Updates').click();
  await expect(page.getByText('Devices and their versions')).toBeVisible();
  await expect(page.getByText('Update available').first()).toBeVisible();
  await shot(page, '15-ota');

  // all eligible: asked for here, answered by the test, so nothing is sent
  const asked: { firmwareId: string; target: { deviceIds: string[] } }[] = [];
  await page.route('**/api/updates', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); asked.push(r.request().postDataJSON()); await r.fulfill({ status: 202, json: { approval: { id: 'apr_test' } } }); });
  await button(page, 'Push update to all eligible').click();
  await expect(page.getByText(`Motor Controller v${latest}`).first()).toBeVisible();
  await button(page, /^Push to devices \(\d+\)$/).click();
  await expect(page.getByText(/Write a short reason[\s\S]*Enter your password/)).toBeVisible();
  await page.getByLabel('Reason').fill('Newest version for all');
  await page.getByLabel('Your password').fill(u.password);
  await shot(page, '16-ota-all');
  await button(page, /^Push to devices \(\d+\)$/).click();
  await expect(page.getByText(/^Requests sent for approval: 1/)).toBeVisible();
  expect(asked).toHaveLength(1);
  expect(asked[0]!.target.deviceIds.length).toBeGreaterThan(0);
  await page.unroute('**/api/updates');

  // one device, for real
  const reason = `App update ${Date.now()}`;
  await button(page, `Update BOREWELL-MOTOR-01 to ${latest}`).click();
  await page.getByLabel('Reason').fill(reason);
  await page.getByLabel('Your password').fill(u.password);
  await shot(page, '17-ota-one');
  await button(page, 'Push').last().click();
  await expect(page.getByText(/^Waits until/)).toBeVisible();
  await expect(button(page, 'Approve')).toHaveCount(0); // not one's own

  const ctx = await browser.newContext({ baseURL: 'http://localhost:8090', viewport: page.viewportSize()!, hasTouch: true });
  const p = await ctx.newPage();
  await signIn(p, u.approver);
  await button(p, 'Approvals').click();
  await button(p, /Motor Controller/).first().click();
  await expect(p.getByText(reason)).toBeVisible();
  await button(p, 'Approve').click();
  await p.getByLabel('Your password').fill(u.approver.password);
  await button(p, 'Approve').last().click();
  await expect(p.getByText(/^Approved by/)).toBeVisible();
  await ctx.close();

  await page.getByLabel(/back/i).filter({ visible: true }).first().click();
  await expect(page.getByRole('progressbar', { name: 'Progress of BOREWELL-MOTOR-01' }).filter({ visible: true })).toBeVisible({ timeout: 25_000 });
  await shot(page, '18-ota-running');
  await button(page, new RegExp(`^Details: Motor Controller v${latest.replace(/\./g, '\\.')}$`)).first().click();
  await expect(page.getByText(new RegExp(reason)).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText('Updated', { exact: true })).toBeVisible({ timeout: 60_000 });
  await shot(page, '19-ota-job');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect(problems).toEqual([]);
  await motorOnOldVersion(page); // as it was, for the website's own tests
});

test('a Viewer has no OTA Updates', async ({ page }) => {
  await page.route('**/api/auth/me', async (r) => { const x = await r.fetch(); const me = await x.json(); await r.fulfill({ response: x, json: { ...me, role: 'Viewer' } }); });
  const u = testUser().approver;
  const r = await page.request.post('/api/auth/login', { data: { email: u.email, password: u.password } });
  expect(r.ok(), await r.text()).toBe(true); // says so when the console's sign-in limit is reached
  await page.goto('/');
  await page.getByRole('tab', { name: /More/ }).click();
  await expect(button(page, 'Sign out')).toBeVisible();
  await expect(button(page, 'OTA Updates')).toHaveCount(0);
});

test('the photo of a device, added on the website, shows on its page', async ({ page }) => {
  const u = testUser();
  await page.goto('/');
  const jpeg = Buffer.from(await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const g = c.getContext('2d')!; g.fillStyle = '#7db4e6'; g.fillRect(0, 0, 640, 480); g.fillStyle = '#556'; g.fillRect(220, 120, 200, 300); return c.toDataURL('image/jpeg').split(',')[1]!; }), 'base64');
  await page.route(/\/api\/devices\/[^/?]+$/, async (r) => { const res = await r.fetch(); const j = await res.json(); j.device.photoAt = '2026-12-28T08:00:00.000Z'; await r.fulfill({ response: res, json: j }); });
  await page.route(/\/api\/devices\/[^/]+\/photo\?/, (r) => r.fulfill({ contentType: 'image/jpeg', body: jpeg }));
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password', { exact: true }).fill(u.password);
  await button(page, 'Sign in').click();
  await page.getByRole('tab', { name: /Devices/ }).click();
  await page.getByLabel('Search name or location').fill('van-gps');
  await button(page, /van-gps.*Online/i).first().click();
  await expect(page.getByLabel(/^Photo of /)).toBeVisible();
  await shot(page, 'photo');
});
