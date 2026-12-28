/** Lists on a phone: each row is a box with its name on top; nothing runs over an edge. */
import { expect, test } from '@playwright/test';

test('every list is boxes on a phone, and a table on wider screens', async ({ page }, info) => {
  test.setTimeout(120_000);
  const phone = info.project.name.startsWith('phone');
  for (const url of ['/manage/users', '/manage/devices', '/alerts', '/alerts/rules', '/manage/audit', '/manage/messages', '/updates', '/billing', '/settings/intervals']) {
    await page.goto(url);
    const row = page.locator('table.ltable:not(.perm-table) > tbody > tr').first();
    await expect(row, url).toBeVisible();
    const seen = await row.evaluate((tr) => {
      const cells = [...tr.querySelectorAll('td')].filter((c) => c.offsetParent !== null);
      const top = Math.min(...cells.map((c) => c.getBoundingClientRect().top));
      const name = tr.querySelector('.primary-cell');
      return {
        look: getComputedStyle(tr).display, side: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        over: cells.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => c.textContent),
        nameFirst: !name || name.getBoundingClientRect().top <= top + 1,
      };
    });
    expect(seen.side, url).toBeLessThanOrEqual(0);
    expect(seen.look, url).toBe(phone ? 'grid' : 'table-row');
    if (phone) { expect(seen.over, url).toEqual([]); expect(seen.nameFirst, url).toBe(true); }
  }
});

test('Devices can be filtered by online and offline', async ({ page }) => {
  await page.route('**/api/network', async (r) => {
    const res = await r.fetch(); const j = await res.json();
    const first = j.sites.flatMap((s: { stops: { slug: string }[] }) => s.stops).find((d: { slug: string }) => d.slug === 'ohss-overhead-tank');
    first.lastSeenAt = new Date(Date.now() - 7_200_000).toISOString(); first.connectivity = 'offline';
    await r.fulfill({ response: res, json: j });
  });
  // no live readings, so that the tank stays offline while the test looks
  await page.routeWebSocket(/\/(ws|live)/, () => undefined);
  await page.goto('/manage/devices');
  const status = page.getByLabel('Status', { exact: true });
  const rows = page.locator('table.ltable > tbody > tr');
  await status.selectOption({ label: 'Offline' });
  await expect(rows.filter({ hasText: 'OHSS-OVERHEAD-TANK' })).toHaveCount(1);
  for (const text of await rows.locator('.state').allTextContents()) expect(text).toContain('Offline');
  await status.selectOption({ label: 'Online' });
  await expect(rows.first()).toBeVisible();
  await expect(rows.filter({ hasText: 'OHSS-OVERHEAD-TANK' })).toHaveCount(0);
  for (const text of await rows.locator('.state').allTextContents()) expect(text).not.toMatch(/Offline|Waiting/);
});
