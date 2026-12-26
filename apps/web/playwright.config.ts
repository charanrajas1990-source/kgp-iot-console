import { execFileSync } from 'node:child_process';
import { defineConfig, devices } from '@playwright/test';

/**
 * Runs against the local dev stack (`pnpm dev`). Uses the installed Google Chrome.
 * Before the run, creates or resets the development-only test Admin.
 */
if (!process.env.E2E_SKIP_USER) {
  execFileSync('pnpm', ['--filter', '@kgp/api', 'e2e-user'], { stdio: 'inherit' });
  process.env.E2E_SKIP_USER = '1';
}

const PWA_URL = process.env.PWA_URL ?? 'http://localhost:4173';

const sizes = [
  { name: 'phone-375', viewport: { width: 375, height: 812 }, hasTouch: true },
  { name: 'tablet-768', viewport: { width: 768, height: 1024 } },
  { name: 'desktop-1440', viewport: { width: 1440, height: 900 } },
];

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: process.env.WEB_URL ?? 'http://localhost:5173', timezoneId: 'Asia/Kolkata', locale: 'en-IN' },
  projects: [
    ...sizes.flatMap(({ name, ...use }) => [
      { name: `setup-${name}`, testMatch: /auth\.setup\.ts/, use: { ...use, channel: 'chrome' } },
      { name, testIgnore: /auth\.setup\.ts|phase4/, dependencies: [`setup-${name}`], use: { ...use, channel: 'chrome', storageState: `../../.data/e2e-state-setup-${name}.json` } },
    ]),
    // Phase 4: the installable app. Runs against the production build (the service worker exists only there).
    // iPhone uses WebKit, Safari's engine, with iPhone settings; Android uses Chrome with Pixel settings.
    // These are emulations on this Mac, not real phones.
    { name: 'pwa-iphone', testMatch: /phase4/, use: { ...devices['iPhone 13'], baseURL: PWA_URL, timezoneId: 'Asia/Kolkata', locale: 'en-IN' } },
    { name: 'pwa-android', testMatch: /phase4/, use: { ...devices['Pixel 7'], channel: 'chrome', baseURL: PWA_URL, timezoneId: 'Asia/Kolkata', locale: 'en-IN' } },
  ],
  webServer: {
    command: 'pnpm build && pnpm preview',
    url: PWA_URL,
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
