/** Shows the app in a browser on this computer: the built web preview, with /api passed to the local server. Development only. */
import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const root = join(import.meta.dirname, '../dist/web'), port = Number(process.env.PORT ?? 8090), api = Number(process.env.API_PORT ?? 3100);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.json': 'application/json', '.ttf': 'font/ttf', '.png': 'image/png', '.ico': 'image/x-icon' };
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname;
  if (path.startsWith('/api/')) {
    const { origin: _o, ...headers } = req.headers; // a phone app sends no Origin either
    req.pipe(request({ host: '127.0.0.1', port: api, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }).on('error', () => { res.writeHead(502).end(); }));
    return;
  }
  const file = normalize(join(root, decodeURIComponent(path)));
  const body = file.startsWith(root) ? await readFile(extname(file) ? file : join(root, 'index.html')).catch(() => null) : null;
  if (!body) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file) || '.html'] ?? 'application/octet-stream' }).end(body);
}).listen(port, '127.0.0.1', () => console.log(`App preview: http://localhost:${port}`));
