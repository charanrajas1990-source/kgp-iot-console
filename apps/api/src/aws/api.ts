/** Lambda entry: the same Fastify app as locally, behind API Gateway HTTP API (payload 2.0). */
import awsLambdaFastify, { type PromiseHandler } from '@fastify/aws-lambda';
import { buildApp } from '../http/app.ts';
import { awsRuntime } from './runtime.ts';

type Proxy = PromiseHandler;
let ready: Promise<{ proxy: Proxy; settle: () => Promise<void> }> | undefined;

async function init() {
  const rt = await awsRuntime();
  const app = await buildApp({ config: rt.config, stores: rt.stores, hub: rt.push, clock: rt.clock, health: rt.health, publisher: rt.publisher, notifier: rt.notifier });
  await app.ready();
  return { proxy: awsLambdaFastify(app, { decorateRequest: false, binaryMimeTypes: ['application/octet-stream', 'image/png', 'image/jpeg', 'image/webp'] }) as Proxy, settle: () => rt.push.settle() };
}

export const handler = async (event: Parameters<Proxy>[0], context: Parameters<Proxy>[1]) => {
  const p = (ready ??= init().catch((err: unknown) => { ready = undefined; throw err; }));
  const { proxy, settle } = await p;
  try {
    return await proxy(event, context);
  } finally {
    // Command and alert updates to browsers must leave before the Lambda pauses.
    await settle();
  }
};
