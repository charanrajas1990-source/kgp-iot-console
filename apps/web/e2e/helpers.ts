import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, request, type APIRequestContext, type Page, type TestInfo } from '@playwright/test';

/** Created by `pnpm --filter @kgp/api e2e-user` (development only). */
export function testUser(): { email: string; password: string; approver: { email: string; password: string } } {
  return JSON.parse(readFileSync(fileURLToPath(new URL('../../../.data/e2e-user.json', import.meta.url)), 'utf8'));
}

export async function signIn(page: Page) {
  const u = testUser();
  await page.goto('/login');
  await page.getByLabel('Email').fill(u.email);
  await page.getByLabel('Password', { exact: true }).fill(u.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Fleet overview' })).toBeVisible();
}

export const SIM = process.env.SIM_CONTROL ?? 'http://127.0.0.1:3999';

export async function scenario(slug: string, mode: string) {
  const r = await fetch(`${SIM}/scenario`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ slug, mode }) });
  if (!r.ok) throw new Error(`simulator: ${r.status}`);
}

export async function shot(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  // Full-page captures repeat a sticky header mid-page; un-stick it for the picture only.
  // Set from script, not an injected <style>, which the Content-Security-Policy refuses.
  await page.evaluate(() => { const b = document.querySelector<HTMLElement>('.topbar'); if (b) b.style.setProperty('position', 'static', 'important'); });
  await page.screenshot({ path: `screenshots/${name}-${info.project.name}.png`, fullPage: true });
}

/** The current authenticator code for a base32 secret (RFC 6238), `offset` steps of 30 s ahead. */
export function totpNow(secret: string, offset = 0): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const ch of secret.replace(/\s/g, '').toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(ch); bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + offset));
  const h = createHmac('sha1', Buffer.from(bytes)).update(msg).digest();
  const o = h[h.length - 1]! & 15;
  return String((((h[o]! & 127) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!) % 1_000_000).padStart(6, '0');
}

/** Fills the password-and-reason dialog. */
export async function confirmWith(page: Page, reason: string, button: string) {
  const d = page.getByRole('alertdialog');
  await d.getByLabel('Reason').fill(reason);
  await d.getByLabel('Your password').fill(testUser().password);
  await d.getByRole('button', { name: button }).click();
}

const approverState = '../../.data/e2e-state-approver.json';
/** Signs the second Admin in once per run; later calls reuse the session. */
export async function signInApprover(baseURL: string) {
  const ctx = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL } });
  const r = await ctx.post('/api/auth/login', { data: testUser().approver });
  expect(r.ok(), await r.text()).toBe(true);
  await ctx.storageState({ path: approverState });
  await ctx.dispose();
}
export const approver = { state: approverState };
async function asApprover<T>(page: Page, fn: (c: APIRequestContext, csrf: string) => Promise<T>): Promise<T> {
  const baseURL = new URL(page.url()).origin;
  const ctx = await request.newContext({ baseURL, storageState: approverState, extraHTTPHeaders: { origin: baseURL } });
  try { return await fn(ctx, (await (await ctx.get('/api/auth/me')).json()).csrfToken); } finally { await ctx.dispose(); }
}

/** The page shows a request that waits: the second Admin approves it, and the page shows that. */
export async function approve(page: Page) {
  await expect(page).toHaveURL(/\/approvals\/apr_/);
  await expect(page.getByText('Sent for approval. Nothing has happened yet.')).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').pop();
  await asApprover(page, async (c, csrf) => {
    const r = await c.post(`/api/approvals/${id}/approve`, { data: { password: testUser().approver.password }, headers: { 'x-csrf-token': csrf } });
    expect(r.ok(), await r.text()).toBe(true);
  });
  await page.reload();
  await expect(page.getByText('Approved by Test Approver')).toBeVisible();
}

/** After "Add user" in the form: reason, password, approval; then the one-time password. Ends on the Users page. */
export async function finishAddUser(page: Page, email: string): Promise<string> {
  await confirmWith(page, 'New colleague', 'Add user');
  await approve(page);
  await page.getByRole('main').getByRole('link', { name: 'Users', exact: true }).click();
  await page.getByRole('row').filter({ hasText: email }).getByRole('button', { name: /^Reset password/ }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Reset password' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('One-time password');
  return (await page.getByRole('alertdialog').locator('.otp').innerText()).trim();
}
