import { defineConfig } from '@playwright/test';
/** The phone app (mobile/), driven in a browser at phone size. Needs the local server and `node mobile/tools/preview.mjs`. */
export default defineConfig({ testDir: './e2e-app', timeout: 90_000, workers: 1, use: { baseURL: 'http://localhost:8090', viewport: { width: 390, height: 844 }, hasTouch: true, channel: 'chrome', trace: 'off' } });
