import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, type Page, type TestInfo } from '@playwright/test';

/** Created by `pnpm --filter @kgp/api e2e-user` (development only). */
export function testUser(): { email: string; password: string } {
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
