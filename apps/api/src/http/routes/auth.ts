import { FEATURES, type Me, type SessionDto } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changePassword, completeSecondStep, confirmTwoStepSetup, issueWsTicket, login, logout, removeTwoStep, signOutOthers, startTwoStepSetup } from '../../domain/auth.ts';
import { completeReset, requestReset } from '../../domain/password-reset.ts';
import type { Session } from '../../store/ephemeral.ts';
import type { User } from '../../store/users.ts';
import { clientIp, requireAuth, type AppDeps } from '../app.ts';

export function meFor(deps: AppDeps, user: User, session: Session, requireTwoStep = false): Me {
  return {
    id: user.id, name: user.name, email: user.email, role: user.role, siteIds: user.siteIds,
    ...(user.deviceIds?.length ? { deviceIds: user.deviceIds } : {}), ...(user.vendor ? { vendor: user.vendor } : {}), ...(user.phone ? { phone: user.phone } : {}),
    mustChangePassword: user.mustChangePassword, twoStep: Boolean(user.totpSecret), mustSetUpTwoStep: requireTwoStep && !user.totpSecret,
    csrfToken: session.csrfToken,
    features: { ...FEATURES, email: FEATURES.email && deps.notifier.email.configured, devOutbox: !deps.config.production && deps.config.email.transport === 'outbox' },
    environment: deps.config.env, simulated: deps.config.simulatorEnabled,
  };
}

/** "Chrome on Android" from a browser's user-agent, for the sessions list. */
function describeAgent(ua: string): string {
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iPhone or iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export const authRoutes = (deps: AppDeps): FastifyPluginAsyncZod => async (app) => {
  const requireTwoStep = async () => Boolean((await deps.stores.settings.get()).requireTwoStep);
  const cookieOpts = {
    path: '/', httpOnly: true, sameSite: 'strict' as const, secure: deps.config.cookie.secure,
    maxAge: Math.floor(deps.config.sessionMaxMs / 1000),
  };

  app.post('/auth/login', {
    schema: { body: z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }) },
  }, async (req, reply) => {
    const r = await login(deps, req.body.email, req.body.password, { ip: clientIp(req, deps.config), ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}) });
    if (!r.ok && r.reason === 'second_step') return reply.status(202).send({ code: 'SECOND_STEP', challenge: r.challenge });
    if (!r.ok) {
      if (r.reason === 'rate_limited') return reply.status(429).send({ code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Wait 15 minutes, then try again.' });
      if (r.reason === 'disabled') return reply.status(403).send({ code: 'DISABLED', message: 'This account is turned off. Ask an Admin to turn it back on.' });
      return reply.status(401).send({ code: 'INVALID_LOGIN', message: 'Email or password is not correct.' });
    }
    reply.setCookie(deps.config.cookie.name, r.token, cookieOpts);
    return meFor(deps, r.user, r.session, await requireTwoStep());
  });

  app.post('/auth/login/second-step', {
    schema: { body: z.object({ challenge: z.string().min(1).max(100), code: z.string().min(1).max(12) }) },
  }, async (req, reply) => {
    const r = await completeSecondStep(deps, req.body.challenge, req.body.code, { ip: clientIp(req, deps.config), ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}) });
    if (!r.ok) {
      if (r.reason === 'rate_limited') return reply.status(429).send({ code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Wait 15 minutes, then try again.' });
      return reply.status(401).send({ code: 'INVALID_CODE', message: 'The code is not correct or has expired. Check the time on your phone, or sign in again.' });
    }
    reply.setCookie(deps.config.cookie.name, r.token, cookieOpts);
    return meFor(deps, r.user, r.session, await requireTwoStep());
  });

  // ---------- My profile: sessions and the second step ----------
  app.get('/auth/sessions', async (req) => {
    const { user, session } = requireAuth(req);
    const list = await deps.stores.ephemeral.userSessions(user.id);
    const sessions: SessionDto[] = list.map((s) => ({
      id: s.tokenHash.slice(0, 12), createdAt: s.createdAt, lastUsedAt: s.lastUsedAt, ...(s.ip ? { ip: s.ip } : {}),
      ...(s.userAgent ? { device: describeAgent(s.userAgent) } : {}), current: s.tokenHash === session.tokenHash,
    }));
    return { sessions };
  });
  app.post('/auth/sessions/sign-out-others', async (req) => {
    const { user, session } = requireAuth(req);
    return { signedOut: await signOutOthers(deps, user, session) };
  });
  app.post('/auth/two-step/start', async (req) => {
    const { user } = requireAuth(req);
    return startTwoStepSetup(deps, user);
  });
  app.post('/auth/two-step/confirm', { schema: { body: z.object({ code: z.string().min(1).max(12) }) } }, async (req, reply) => {
    const { user, session } = requireAuth(req);
    if (!(await confirmTwoStepSetup(deps, user, req.body.code))) return reply.status(400).send({ code: 'INVALID_CODE', message: 'The code is not correct. Enter the 6 digits your app shows now.' });
    return meFor(deps, (await deps.stores.users.get(user.id))!, session, await requireTwoStep());
  });
  app.post('/auth/two-step/remove', { schema: { body: z.object({ password: z.string().min(1).max(200) }) } }, async (req, reply) => {
    const { user, session } = requireAuth(req);
    const r = await removeTwoStep(deps, user, req.body.password);
    if (!r.ok) return reply.status(400).send({ code: 'REFUSED', message: r.reason });
    return meFor(deps, (await deps.stores.users.get(user.id))!, session, await requireTwoStep());
  });

  app.post('/auth/logout', async (req, reply) => {
    const { user, session } = requireAuth(req);
    await logout(deps, session, user);
    reply.clearCookie(deps.config.cookie.name, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const { user, session } = requireAuth(req);
    return meFor(deps, user, session, await requireTwoStep());
  });

  app.post('/auth/change-password', {
    schema: { body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }) },
  }, async (req, reply) => {
    const { user, session } = requireAuth(req);
    const r = await changePassword(deps, user, session, req.body.currentPassword, req.body.newPassword);
    if (!r.ok) return reply.status(400).send({ code: 'PASSWORD_REJECTED', message: r.reason });
    const fresh = (await deps.stores.users.get(user.id))!;
    return meFor(deps, fresh, session, await requireTwoStep());
  });

  // Public: whether the sign-in page offers "Forgot password?".
  app.get('/auth/options', async () => ({ passwordResetByEmail: FEATURES.email && deps.notifier.email.configured }));

  const resetDeps = { stores: deps.stores, clock: deps.clock, email: deps.notifier.email, config: deps.config, log: (m: string) => app.log.warn(m) };
  app.post('/auth/forgot', { schema: { body: z.object({ email: z.string().trim().min(3).max(200) }) } }, async (req) => {
    await requestReset(resetDeps, req.body.email, clientIp(req, deps.config));
    // The same answer whether or not the email has an account.
    return { ok: true };
  });
  app.post('/auth/reset', { schema: { body: z.object({ token: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }) } }, async (req, reply) => {
    const r = await completeReset(resetDeps, req.body.token, req.body.newPassword);
    if (!r.ok) return reply.status(400).send({ code: 'RESET_REJECTED', message: r.reason });
    return { ok: true };
  });

  app.post('/ws-ticket', async (req) => {
    const { user, session } = requireAuth(req);
    // Demo (Vercel): functions cannot hold a WebSocket open, so the browser asks for updates instead.
    if (deps.config.demo) return { ticket: '', poll: true };
    const ticket = await issueWsTicket(deps, user, session);
    return deps.config.publicWsUrl ? { ticket, url: deps.config.publicWsUrl } : { ticket };
  });
};
