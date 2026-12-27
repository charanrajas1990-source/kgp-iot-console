/**
 * Makes the app icons from the client's logo mark, traced from their picture (see logo-paths.mjs).
 * Run: node apps/web/scripts-make-icons.mjs  (uses the installed Google Chrome; output goes to apps/web/public/icons)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = fileURLToPath(new URL('./public/icons/', import.meta.url));
mkdirSync(out, { recursive: true });
// White ground, as in the client's own picture. "full" is edge to edge: phones cut their own shape out of it.
const { LOGO_BOX, LOGO_BLUE, LOGO_NAVY, BLUE, NAVY } = await import('./src/components/logo-paths.mjs');
const mark = `<path d="${LOGO_NAVY}" fill="${NAVY}"/><path d="${LOGO_BLUE}" fill="${BLUE}"/>`;
const [bx, by, bw] = LOGO_BOX.split(' ').map(Number);
const put = (share) => { const s = (32 * share) / bw; const m = (32 * (1 - share)) / 2; return `<g transform="translate(${m - bx * s} ${m - by * s}) scale(${s})">${mark}</g>`; };
const svgs = {
  any: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#fff"/>${put(0.86)}</svg>`,
  full: (scale) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" fill="#fff"/>${put(scale)}</svg>`,
};
const jobs = [
  ['icon-192.png', 192, svgs.any],
  ['icon-512.png', 512, svgs.any],
  ['maskable-512.png', 512, svgs.full(0.62)],
  ['maskable-192.png', 192, svgs.full(0.62)],
  ['apple-touch-icon-180.png', 180, svgs.full(0.78)],
];
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
for (const [name, size, svg] of jobs) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.screenshot({ path: out + name, omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
}
for (const [name, share] of [['icon.png', 0.7], ['adaptive.png', 0.52]]) {
  await page.setViewportSize({ width: 1024, height: 1024 });
  await page.setContent(`<html><body style="margin:0">${svgs.full(share).replace('<svg ', '<svg width="1024" height="1024" ')}</body></html>`);
  await page.screenshot({ path: fileURLToPath(new URL(`../../mobile/assets/${name}`, import.meta.url)) });
}
await browser.close();
writeFileSync(fileURLToPath(new URL('./public/favicon.svg', import.meta.url)), svgs.any);
console.log('Icons written to', out);
