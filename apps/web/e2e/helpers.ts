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
