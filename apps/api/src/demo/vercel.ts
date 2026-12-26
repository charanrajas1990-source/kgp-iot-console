/**
 * Vercel function for the hosted demo (SIMULATED DATA ONLY). Bundled by infra/vercel-build.mjs.
 * The demo starts on the first request to an instance (about 10 seconds) and lives as long as it.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { startDemo, type DemoRuntime } from './runtime.ts';

let demo: Promise<DemoRuntime> | undefined;

function start(): Promise<DemoRuntime> {
  demo ??= (async () => {
    const d = await startDemo({ password: process.env.DEMO_PASSWORD ?? '', logger: false });
    await d.app.ready();
    return d;
  })().catch((err: unknown) => { demo = undefined; throw err; });
  return demo;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  let d: DemoRuntime;
  try {
    d = await start();
  } catch (err) {
    // The reason goes to the function log only; DEMO_PASSWORD problems never reach the browser.
    console.error(`Demo failed to start: ${(err as Error).message}`);
    res.statusCode = 503;
    res.setHeader('content-type', 'application/json');
    res.setHeader('cache-control', 'no-store');
    res.end(JSON.stringify({ code: 'DEMO_UNAVAILABLE', message: 'The demo could not start. Try again in a minute.' }));
    return;
  }
  await new Promise<void>((done) => {
    res.once('finish', done);
    res.once('close', done);
    d.app.server.emit('request', req, res);
  });
}
