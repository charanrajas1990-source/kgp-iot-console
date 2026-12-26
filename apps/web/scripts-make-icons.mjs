/**
 * Makes the app icons from the client's logo mark, redrawn and recoloured (see Logo.tsx).
 * Run: node apps/web/scripts-make-icons.mjs  (uses the installed Google Chrome; output goes to apps/web/public/icons)
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = fileURLToPath(new URL('./public/icons/', import.meta.url));
mkdirSync(out, { recursive: true });
const BRAND = '#0B5C5A';
const mark = (stroke) => `<path d="M11 9v14M11 16.5 19.5 9M13.8 14.2 20 23" fill="none" stroke="${stroke}" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/><circle cx="24.4" cy="8.2" r="2" fill="${stroke}"/>`;
// "any": the rounded square as in the app. "full": edge to edge, for maskable and Apple (they apply their own shape);
// the mark is scaled into the central safe zone.
const svgs = {
  any: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="${BRAND}"/>${mark('#fff')}</svg>`,
  full: (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="${BRAND}"/><g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${mark('#fff')}</g></svg>`,
};
const jobs = [
  ['icon-192.png', 192, svgs.any],
  ['icon-512.png', 512, svgs.any],
  ['maskable-512.png', 512, svgs.full(0.72)],
  ['maskable-192.png', 192, svgs.full(0.72)],
  ['apple-touch-icon-180.png', 180, svgs.full(0.82)],
];
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [name, size, svg] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: out + name, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
console.log('Icons written to', out);
