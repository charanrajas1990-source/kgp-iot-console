/**
 * Vercel function for the hosted demo (SIMULATED DATA ONLY). Bundled by infra/vercel-build.mjs.
 *
 * Data lives in the demo's own DynamoDB tables (kgp-console-demo-*), shared by every copy of this
 * function. The function signs in to AWS with Vercel's short-lived OIDC token, exchanged for the role
 * in DEMO_AWS_ROLE_ARN, which may only use those tables. No AWS keys are stored anywhere.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { awsCredentialsProvider } from '@vercel/oidc-aws-credentials-provider';
import { createStores } from '../store/index.ts';
import { buildDemoApp, demoConfig, type DemoApp } from './runtime.ts';

let demo: Promise<DemoApp> | undefined;

function start(): Promise<DemoApp> {
  demo ??= (async () => {
    const roleArn = process.env.DEMO_AWS_ROLE_ARN;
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
