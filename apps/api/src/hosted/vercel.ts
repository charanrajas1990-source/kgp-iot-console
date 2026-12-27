/** Vercel function: the real console's API. Bundled by infra/vercel-build.mjs. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { buildHostedApp, type HostedApp } from './runtime.ts';

let hosted: Promise<HostedApp> | undefined;

function start(): Promise<HostedApp> {
  hosted ??= (async () => {
    // A preview runs code nobody has agreed to yet, so it never opens the real database.
    if (process.env.VERCEL_ENV !== 'production') throw new Error('Only the production deployment runs the console.');
    const h = await buildHostedApp(process.env);
    await h.app.ready();
    return h;
  })().catch((err: unknown) => { hosted = undefined; throw err; });
  return hosted;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let h: HostedApp;
  try {
    h = await start();
  } catch (err) {
    console.error(`The console could not start: ${(err as Error).message}`);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ code: 'UNAVAILABLE', message: 'The console is not available right now. Try again in a minute.' }));
    return;
  }
  await new Promise<void>((done) => {
    res.once('finish', done);
    res.once('close', done);
    h.app.server.emit('request', req, res);
  });
  // Live-update rows must reach the database before the function sleeps; timed jobs may follow the answer.
  await h.settle();
  waitUntil(h.jobs());
}
