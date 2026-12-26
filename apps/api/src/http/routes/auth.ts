import { FEATURES, type Me } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { changePassword, issueWsTicket, login, logout } from '../../domain/auth.ts';
import { completeReset, requestReset } from '../../domain/password-reset.ts';
import type { Session } from '../../store/ephemeral.ts';
import type { User } from '../../store/users.ts';
import { clientIp, requireAuth, type AppDeps } from '../app.ts';

export function meFor(deps: AppDeps, user: User, session: Session): Me {
  return {
    id: user.id, name: user.name, email: user.email, role: user.role, siteIds: user.siteIds,
    mustChangePassword: user.mustChangePassword, csrfToken: session.csrfToken,
    features: { ...FEATURES, email: FEATURES.email && deps.notifier.email.configured, devOutbox: !deps.config.production && deps.config.email.transport === 'outbox' },
    environment: deps.config.env, simulated: deps.config.simulatorEnabled,
  };
}

export const authRoutes = (deps: AppDeps): FastifyPluginAsyncZod => async (app) => {
  const cookieOpts = {
    path: '/', httpOnly: true, sameSite: 'strict' as const, secure: deps.config.cookie.secure,
    maxAge: Math.floor(deps.config.sessionMaxMs / 1000),
  };

  app.post('/auth/login', {
    schema: { body: z.object({ email: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) }) },
  }, async (req, reply) => {
    const r = await login(deps, req.body.email, req.body.password, { ip: clientIp(req, deps.config), ...(req.headers['user-agent'] ? { userAgent: req.headers['user-agent'] } : {}) });
    if (!r.ok) {
      if (r.reason === 'rate_limited') return reply.status(429).send({ code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Wait 15 minutes, then try again.' });
      if (r.reason === 'disabled') return reply.status(403).send({ code: 'DISABLED', message: 'This account is turned off. Ask an Admin to turn it back on.' });
      return reply.status(401).send({ code: 'INVALID_LOGIN', message: 'Email or password is not correct.' });
    }
    reply.setCookie(deps.config.cookie.name, r.token, cookieOpts);
    return meFor(deps, r.user, r.session);
  });

  app.post('/auth/logout', async (req, reply) => {
    const { user, session } = requireAuth(req);
    await logout(deps, session, user);
    reply.clearCookie(deps.config.cookie.name, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/me', async (req) => {
    const { user, session } = requireAuth(req);
    return meFor(deps, user, session);
  });

  app.post('/auth/change-password', {
    schema: { body: z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) }) },
  }, async (req, reply) => {
    const { user, session } = requireAuth(req);
    const r = await changePassword(deps, user, session, req.body.currentPassword, req.body.newPassword);
    if (!r.ok) return reply.status(400).send({ code: 'PASSWORD_REJECTED', message: r.reason });
    const fresh = (await deps.stores.users.get(user.id))!;
    return meFor(deps, fresh, session);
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
