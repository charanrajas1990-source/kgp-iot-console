import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { contentSecurityPolicy, PERMISSIONS_POLICY } from '../../packages/shared/src/csp.ts';

const apiProxy = {
  '/api': { target: `http://127.0.0.1:${process.env.PORT ?? 3100}`, ws: true, changeOrigin: false },
};

export default defineConfig({
  plugins: [
    react(),
    // Installable app. The service worker is our own (sw/sw.ts) so we decide exactly what is kept offline.
    // It runs in builds only (`pnpm build && pnpm preview`), not in the dev server.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'sw',
      filename: 'sw.ts',
      injectRegister: false,
      registerType: 'prompt',
      devOptions: { enabled: false },
      // Fonts for scripts the console does not use (Cyrillic, Greek, Vietnamese) load only if ever needed.
      injectManifest: { globPatterns: ['**/*.{js,css,html,svg,png,woff2}'], globIgnores: ['**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'] },
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon-180.png'],
      manifest: {
        id: '/',
        name: 'KGP Inovation console',
        short_name: 'KGP Console',
        description: 'Monitor and control KGP Inovation devices.',
        lang: 'en-IN',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'any',
        background_color: '#FFFFFF',
        theme_color: '#07292A',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
  server: { port: 5173, strictPort: true, proxy: apiProxy },
  // The production preview sends the same page headers as CloudFront does in AWS, so the installed-app
  // browser tests run under the real Content-Security-Policy.
  preview: {
    port: 4173, strictPort: true, proxy: apiProxy,
    headers: {
      'Content-Security-Policy': contentSecurityPolicy('ws://localhost:4173'),
      'Permissions-Policy': PERMISSIONS_POLICY,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
    },
  },
});
