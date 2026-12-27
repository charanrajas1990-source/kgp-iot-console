/**
 * Vercel function for the hosted demo (SIMULATED DATA ONLY). Bundled by infra/vercel-build.mjs.
 *
 * Three ways to run, chosen by settings:
 * - DATABASE_URL set (used on the live demo): one PostgreSQL database (Supabase, Mumbai) shared by every
 *   copy of this function, which also runs in Mumbai. The first copy fills it.
 * - DEMO_AWS_ROLE_ARN set: data lives in the demo's own DynamoDB tables (kgp-console-demo-*), shared by
 *   every copy of this function. It signs in to AWS with Vercel's short-lived OIDC token, exchanged for
 *   that role, which may only use those tables. No AWS keys are stored anywhere.
 * - Not set: each copy holds its own in-memory demo (DEMO_PASSWORD). It answers within a second or two
 *   of starting and fills the simulated history in the background. Copies do not share data, so a
 *   session made on one copy is unknown to another; a single server (src/demo/serve.ts) avoids that.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { waitUntil } from '@vercel/functions';
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider';
import { createStores } from '../store/index.ts';
import { buildDemoApp, demoConfig, openSharedDemo, startDemo, type DemoApp } from './runtime.ts';

let demo: Promise<DemoApp> | undefined;

function start(): Promise<DemoApp> {
  demo ??= (async () => {
    if (process.env.DATABASE_URL) {
      const shared = await openSharedDemo(process.env, { logger: false });
      await shared.app.ready();
      waitUntil(shared.history);
      return shared;
    }
    const roleArn = process.env.DEMO_AWS_ROLE_ARN;
    if (!roleArn) {
      const local = await startDemo({ password: process.env.DEMO_PASSWORD ?? '', logger: false, historyInBackground: true });
      await local.app.ready();
      // Keep this copy running until the history is in, even after the first answer has gone out.
      waitUntil(local.historyReady);
      return local;
    }
    if (!roleArn || !/^arn:aws:iam::\d{12}:role\/kgp-console-demo-/.test(roleArn)) throw new Error('DEMO_AWS_ROLE_ARN is missing or is not a kgp-console-demo-* role');
    const config = demoConfig(process.env, { AWS_REGION: process.env.DEMO_AWS_REGION ?? 'ap-south-1' });
    const stores = createStores(config, awsCredentialsProvider({ roleArn, roleSessionName: 'kgp-console-demo' }));
    const d = await buildDemoApp({ config, stores, logger: false });
    await d.app.ready();
    return d;
  })().catch((err: unknown) => { demo = undefined; throw err; });
  return demo;
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Vercel sends its OIDC token with each request; the credentials provider also reads it from here.
  const oidc = req.headers['x-vercel-oidc-token'];
  if (typeof oidc === 'string') process.env.VERCEL_OIDC_TOKEN = oidc;
  let d: DemoApp;
  try {
    d = await start();
  } catch (err) {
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
  // Live-update rows written while answering must reach the database before the function sleeps.
  await d.settle().catch((err: Error) => console.error(`Live updates not stored: ${err.message}`));
}
