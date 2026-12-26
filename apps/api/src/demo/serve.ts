/**
 * The hosted demo on one always-the-same server (for example a free Render web service).
 * SIMULATED DATA ONLY. Everything is in this process: the database emulator in memory, the API and
 * the web pages, on one address. One process means one copy of the data, so sessions and devices are
 * consistent. Data starts fresh whenever the server restarts or the host puts it to sleep.
 *
 *   DEMO_PASSWORD=… PORT=10000 pnpm --filter @kgp/api demo-serve     (after building apps/web)
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { contentSecurityPolicy, PERMISSIONS_POLICY } from '@kgp/shared/csp';
import { startDemo } from './runtime.ts';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '../../../web/dist');
if (!existsSync(join(WEB, 'index.html'))) throw new Error(`Web build not found in ${WEB}. Run: pnpm --filter @kgp/web build`);

const PAGE_HEADERS: Record<string, string> = {
  'Content-Security-Policy': contentSecurityPolicy('').trim(),
  'Permissions-Policy': PERMISSIONS_POLICY,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=63072000',
  'X-Robots-Tag': 'noindex',
};
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

function sendFile(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, PAGE_HEADERS).end(); return; }
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
  let file = normalize(join(WEB, path));
  if (!file.startsWith(WEB + sep) || !existsSync(file) || !statSync(file).isFile()) file = join(WEB, 'index.html'); // app routes
  const name = file.slice(WEB.length + 1);
  const cache = name.startsWith(`assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
  res.writeHead(200, { ...PAGE_HEADERS, 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream', 'Cache-Control': cache });
  if (req.method === 'HEAD') { res.end(); return; }
  createReadStream(file).pipe(res);
}

const started = Date.now();
// A small free server: history of the last DEMO_HISTORY_DAYS days in hourly detail (default 3), filled
// in the background after start; the simulation moves on the timer below, not inside requests.
process.env.DEFAULT_INTERVAL_SEC ??= '30'; // simulated devices report every 30 s unless set
const historyDays = Math.min(7, Math.max(1, Number(process.env.DEMO_HISTORY_DAYS ?? 3) || 3));
const demo = await startDemo({ password: process.env.DEMO_PASSWORD ?? '', env: process.env, logger: false, historyInBackground: true, hourlyHistoryDays: historyDays, simulateOnRequest: false });
await demo.app.ready();

const server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/api' || url.startsWith('/api/') || url.startsWith('/api?')) {
    for (const [k, v] of Object.entries(PAGE_HEADERS)) res.setHeader(k, v);
    demo.app.server.emit('request', req, res);
    return;
  }
  sendFile(req, res);
});
const port = Number(process.env.PORT ?? 10000);
server.listen(port, '0.0.0.0', () => console.log(`Demo (SIMULATED DATA) ready on port ${port} in ${Date.now() - started} ms.`));

// The simulation runs at the start of requests; keep it moving while someone has the page open.
const tick = setInterval(() => { void demo.simulation.catchUp().catch((e: Error) => console.error(`Simulation: ${e.message}`)); }, 5000);
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.once(sig, () => { clearInterval(tick); server.close(); void demo.stop().finally(() => process.exit(0)); });
}
