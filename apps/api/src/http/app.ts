import cookie from '@fastify/cookie';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import websocket from '@fastify/websocket';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { requestAddress } from '../store/request-address.ts';
import type { LiveEvent } from '@kgp/shared';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { NONCE_HEADER, roleAllows, sealContext, TIME_HEADER, type Action } from '@kgp/shared';
import type { Config } from '../config.ts';
import { authenticate, toPrincipal, type AuthedUser } from '../domain/auth.ts';
import { ConflictError, ForbiddenError, InputError, NotFoundError, TooManyError } from '../domain/errors.ts';
import type { IngestHealth } from '../domain/ingest.ts';
import type { LiveHubLike } from '../live/push.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import type { Notifier } from '../notify/notifier.ts';
import type { Session } from '../store/ephemeral.ts';
import type { Stores } from '../store/index.ts';
import type { User } from '../store/users.ts';
import { PasswordSeal, REQUEST_WINDOW_MS, SealError } from './seal.ts';
import { commandOutcome, updateOutcome } from '../domain/alerts.ts';
import type { ApprovalDeps } from '../domain/approvals.ts';
import { approvalRoutes } from './routes/approvals.ts';
import { updateRoutes } from './routes/updates.ts';
import { authRoutes } from './routes/auth.ts';
import { automationRoutes } from './routes/automation.ts';
import { controlRoutes } from './routes/control.ts';
import { businessRoutes } from './routes/business.ts';
import { fleetRoutes } from './routes/fleet.ts';
import { liveRoutes } from './routes/live.ts';
import { manageRoutes } from './routes/manage.ts';

export interface AppDeps {
  config: Config;
  stores: Stores;
  hub: LiveHubLike;
  clock: () => Date;
  health: IngestHealth;
  publisher: CommandPublisher;
  notifier: Notifier;
  /** Demo only: brings the simulated devices up to date before each request (see src/demo). */
  beforeRequest?: () => Promise<void>;
  /** Where no WebSocket can stay open (Vercel, the demo): live updates as shared rows that browsers ask for (src/live/shared-log.ts). */
  liveLog?: { since(cursor: string | undefined, scope: { siteIds: string[] | '*'; deviceIds?: string[] }): Promise<{ cursor: string; events: LiveEvent[] }> };
  /** The secret the password-sealing key is made from: the same in every server copy. Default: random, for one process. */
  secretSeed?: Buffer;
  /** On the one server: whether each part works, for monitoring. Only yes or no, no details. */
  checks?: () => Promise<Record<string, boolean>>;
  /** Off to silence request logs (tests, demo). Default: on, except APP_ENV=test. */
  logger?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: { user: User; session: Session; principal: AuthedUser };
  }
}

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export async function buildApp(deps: AppDeps) {
  const app = Fastify({
    logger: deps.config.env === 'test' || deps.logger === false ? false : { level: 'info', redact: ['req.headers.cookie', 'req.headers["x-csrf-token"]', 'res.headers["set-cookie"]'] },
    trustProxy: deps.config.production || deps.config.demo,
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 16 * 1024 } });

  if (!deps.config.production && !deps.config.demo) {
    await app.register(swagger, {
      openapi: { info: { title: 'KGP Inovation Unified IoT Console API', version: '0.1.0' } },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/api/docs' });
  }

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) return reply.status(err.status).send({ code: err.code, message: err.message });
    if (err instanceof InputError) return reply.status(400).send({ code: 'INVALID_INPUT', message: err.message, errors: err.errors });
    if (err instanceof NotFoundError) return reply.status(404).send({ code: 'NOT_FOUND', message: err.message });
    if (err instanceof ForbiddenError) return reply.status(403).send({ code: 'FORBIDDEN', message: err.message });
    if (err instanceof ConflictError) return reply.status(409).send({ code: 'CONFLICT', message: err.message });
    if (err instanceof TooManyError) return reply.status(429).send({ code: 'RATE_LIMITED', message: err.message });
    const e = err as { validation?: unknown; statusCode?: number; message?: string };
    if (e.validation) return reply.status(400).send({ code: 'INVALID_INPUT', message: 'Some fields are missing or not valid. Check the form and try again.' });
    if (e.statusCode && e.statusCode < 500) return reply.status(e.statusCode).send({ code: 'BAD_REQUEST', message: e.message ?? 'Bad request' });
    req.log.error(err);
    return reply.status(500).send({ code: 'SERVER_ERROR', message: 'Something went wrong on the server. Try again; if it keeps happening, tell an Admin.' });
  });

  // Every audit entry made while answering this request shows where it came from. Reading the body leaves the
  // first context, so it is entered again before the handler.
  for (const at of ['onRequest', 'preHandler'] as const) app.addHook(at, (req: FastifyRequest, _reply: FastifyReply, done: () => void) => requestAddress.run(clientIp(req, deps.config), done));

  // Security headers for API responses (CloudFront adds the page-level ones in AWS).
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    // Only a photo may be kept, and then the browser asks each time whether it may still show it.
    if (reply.getHeader('cache-control') !== 'private, no-cache') reply.header('Cache-Control', 'no-store');
  });

  // On AWS every request must come through the website's host (Vercel, or CloudFront), which adds a secret
  // header. Direct calls are refused, so the address of the person that host passes on can be trusted.
  // Open to all on the one server: its health, a device's own update file, and live updates (single-use ticket).
  const verify = deps.config.originVerify ? Buffer.from(deps.config.originVerify) : undefined;
  if (verify) {
    app.addHook('onRequest', async (req, reply) => {
      const path = req.url.split('?')[0]!;
      if (deps.config.server && req.method === 'GET' && (path === '/api/health' || path === '/api/ws' || path.startsWith('/api/fw/'))) return;
      const got = req.headers['x-kgp-origin-verify'];
      const b = typeof got === 'string' ? Buffer.from(got) : Buffer.alloc(0);
      if (b.length !== verify.length || !timingSafeEqual(b, verify)) {
        return reply.status(403).send({ code: 'FORBIDDEN', message: 'Use the console address.' });
      }
    });
  }

  if (deps.beforeRequest) {
    const before = deps.beforeRequest;
    app.addHook('onRequest', async (req) => {
      if (req.url.startsWith('/api/')) await before();
    });
  }

  // Passwords arrive encrypted inside the request (scope SEC-02) and are opened here, before validation.
  const seal = new PasswordSeal(deps.secretSeed ?? (deps.config.originVerify ? Buffer.from(deps.config.originVerify) : randomBytes(32)));
  app.get('/api/auth/key', async () => ({ kid: seal.kid, publicKey: seal.publicKey, time: deps.clock().toISOString() }));
  const header = (req: FastifyRequest, name: string) => { const v = req.headers[name]; return typeof v === 'string' ? v : ''; };
  app.addHook('preValidation', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || !req.body) return;
    try {
      seal.openBody(req.body, sealContext(req.method, req.url.split('?')[0]!, header(req, NONCE_HEADER), header(req, TIME_HEADER)), deps.config.strictRequests);
    } catch (err) {
      if (!(err instanceof SealError)) throw err;
      return reply.status(400).send({ code: err.code, message: 'The password could not be read safely. Reload the page and try again.' });
    }
  });
  /** Every change carries a one-time number and a time stamp, so a copied request is refused (scope SEC-03). */
  const oneTime = async (req: FastifyRequest): Promise<string | undefined> => {
    const nonce = header(req, NONCE_HEADER);
    const time = Date.parse(header(req, TIME_HEADER));
    if (!nonce && !deps.config.strictRequests) return undefined;
    if (!/^[\w-]{16,64}$/.test(nonce) || Number.isNaN(time)) return 'The page is out of date. Reload it and try again.';
    const now = deps.clock().getTime();
    if (Math.abs(now - time) > REQUEST_WINDOW_MS) return 'This request is too old. Try again.';
    return (await deps.stores.ephemeral.useOnce(nonce, new Date(now + 2 * REQUEST_WINDOW_MS))) ? undefined : 'This request was already used once. Try again.';
  };

  // Session + CSRF for every /api route except the public ones.
  const publicRoutes = new Set(['/api/auth/login', '/api/auth/login/second-step', '/api/health', '/api/auth/options', '/api/auth/key', '/api/org/logo', '/api/auth/forgot', '/api/auth/reset']);
  const allowedBeforePasswordChange = new Set(['/api/auth/me', '/api/auth/change-password', '/api/auth/logout']);
  const allowedBeforeTwoStep = new Set([...allowedBeforePasswordChange, '/api/auth/two-step/start', '/api/auth/two-step/confirm']);
  const twoStepCompulsory = async () => {
    const now = Date.now();
    if (twoStepCache.until < now) twoStepCache = { until: now + 10_000, on: Boolean((await deps.stores.settings.get()).requireTwoStep) };
    return twoStepCache.on;
  };
  app.addHook('preHandler', async (req: FastifyRequest, reply: FastifyReply) => {
    const path = req.routeOptions.url ?? req.url;
    if (!path.startsWith('/api/') || path.startsWith('/api/docs') || path === '/api/ws') return;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      const sameHost = deps.config.allowSameHostOrigin && origin === `https://${req.headers.host}`;
      if (origin && !sameHost && !deps.config.allowedOrigins.includes(origin)) {
        return reply.status(403).send({ code: 'BAD_ORIGIN', message: 'This request came from another website and was blocked.' });
      }
    }
    const changes = req.method !== 'GET' && req.method !== 'HEAD';
    // A device's firmware download: the address itself is the key, checked by the route.
    if (path.startsWith('/api/fw/') && req.method === 'GET') return;
    if (publicRoutes.has(path)) {
      const refused = changes ? await oneTime(req) : undefined;
      if (refused) return reply.status(400).send({ code: 'REPLAY', message: refused });
      return;
    }
    const found = await authenticate(deps, req.cookies[deps.config.cookie.name]);
    if (!found) return reply.status(401).send({ code: 'NOT_SIGNED_IN', message: 'Your session has ended. Sign in again.' });
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-csrf-token'] !== found.session.csrfToken) {
      return reply.status(403).send({ code: 'CSRF', message: 'The page is out of date. Reload it and try again.' });
    }
    if (changes) {
      const refused = await oneTime(req);
      if (refused) return reply.status(400).send({ code: 'REPLAY', message: refused });
    }
    if (found.user.mustChangePassword && !allowedBeforePasswordChange.has(path)) {
      return reply.status(403).send({ code: 'PASSWORD_CHANGE_REQUIRED', message: 'Set a new password before continuing.' });
    }
    if (!found.user.totpSecret && !allowedBeforeTwoStep.has(path) && (await twoStepCompulsory())) {
      return reply.status(403).send({ code: 'TWO_STEP_REQUIRED', message: 'Set up the second sign-in step before continuing.' });
    }
    req.auth = { ...found, principal: toPrincipal(found.user) };
  });

  app.get('/api/health', async (_req, reply) => {
    if (!deps.checks) return { ok: true };
    const parts = await deps.checks();
    const ok = Object.values(parts).every(Boolean);
    return reply.status(ok ? 200 : 503).send({ ok, ...parts });
  });

  await app.register(authRoutes(deps), { prefix: '/api' });
  await app.register(fleetRoutes(deps), { prefix: '/api' });
  await app.register(liveRoutes(deps), { prefix: '/api' });
  // Everything the approval step may have to run later, in one place.
  const approvalDeps: ApprovalDeps = {
    stores: deps.stores, clock: deps.clock, publisher: deps.publisher, live: deps.hub, hub: deps.hub, email: deps.notifier.email, ...(deps.notifier.push ? { push: deps.notifier.push } : {}),
    config: deps.config, log: (m) => app.log.warn(m),
  };
  approvalDeps.onOutcome = (c, ok) => commandOutcome(approvalDeps, c, ok);
  approvalDeps.onUpdateOutcome = (d, version, ok) => updateOutcome(approvalDeps, d, version, ok);
  await app.register(manageRoutes(deps, approvalDeps), { prefix: '/api' });
  await app.register(updateRoutes(deps, approvalDeps), { prefix: '/api' });
  await app.register(approvalRoutes(approvalDeps), { prefix: '/api' });
  await app.register(controlRoutes(deps, approvalDeps), { prefix: '/api' });
  await app.register(automationRoutes(deps, approvalDeps), { prefix: '/api' });
  await app.register(businessRoutes(deps), { prefix: '/api' });

  return app;
}

export type App = Awaited<ReturnType<typeof buildApp>>;

/**
 * Whether the second step is compulsory, read at most every 10 seconds. Saving the setting clears it
 * here at once; other server instances follow within 10 seconds.
 */
let twoStepCache = { until: 0, on: false };
export const forgetTwoStepSetting = () => { twoStepCache = { until: 0, on: false }; };

/** Role check for routes that only some roles may use at all (sites are checked per item). */
export function requireRole(req: FastifyRequest, action: Action) {
  const a = requireAuth(req);
  if (!roleAllows(a.principal.role, action)) throw new HttpError(403, 'FORBIDDEN', 'Your role cannot do this. Ask an Admin if you need it.');
  return a;
}

/**
 * The person's IP address, for rate limits and the audit log. Behind CloudFront it is the
 * CloudFront-Viewer-Address header ("ip:port"), trusted only because requests without the
 * origin-verify header were already refused. On the one server it is the address Vercel saw, passed on by
 * our own web server in x-kgp-client. Locally it is the socket address.
 */
export function clientIp(req: FastifyRequest, config: Pick<Config, 'originVerify'> & { server?: boolean }): string {
  if (config.server) {
    const v = req.headers['x-kgp-client'];
    const first = typeof v === 'string' ? v.split(',')[0]!.trim() : '';
    return isIP(first) ? first : req.ip;
  }
  if (config.originVerify) {
    const v = req.headers['cloudfront-viewer-address'];
    if (typeof v === 'string' && v.includes(':')) return v.slice(0, v.lastIndexOf(':')).replace(/^\[|\]$/g, '');
  }
  return req.ip;
}

export function requireAuth(req: FastifyRequest) {
  if (!req.auth) throw new HttpError(401, 'NOT_SIGNED_IN', 'Your session has ended. Sign in again.');
  return req.auth;
}
