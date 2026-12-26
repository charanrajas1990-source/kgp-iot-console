/**
 * Phase 3: device control, alerts, alert rules, settings and the development email outbox.
 * Every route checks role and site on the server.
 */
import { randomBytes } from 'node:crypto';
import { can, FEATURES, OFFLINE_MULTIPLIER, type SettingsDto } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { acknowledge, listAlerts, listRules, resetRule, saveRule, type AlertDeps } from '../../domain/alerts.ts';
import { controlInfo, rebootCandidates, rebootMany, sendCommand, toCommandDto, type CommandDeps } from '../../domain/commands.ts';
import { InputError, NotFoundError } from '../../domain/errors.ts';
import { emailProblem } from '../../notify/notifier.ts';
import { forgetTwoStepSetting, requireAuth, requireRole, type AppDeps } from '../app.ts';

const id = z.string().min(1).max(64).regex(/^[\w-]+$/);
const ruleBody = z.object({
  limit: z.object({ metric: z.string().max(40), low: z.number().finite().optional(), high: z.number().finite().optional() }).optional(),
  enabled: z.boolean(),
  delaySec: z.number().int(),
  cooldownMin: z.number().int(),
  email: z.boolean(),
  offline: z.object({ enabled: z.boolean(), email: z.boolean() }),
});

export const controlRoutes = (deps: AppDeps): FastifyPluginAsyncZod => async (app) => {
  const commandDeps: CommandDeps = { stores: deps.stores, clock: deps.clock, publisher: deps.publisher, live: deps.hub, config: deps.config, log: (m) => app.log.warn(m) };
  const alertDeps: AlertDeps = { stores: deps.stores, clock: deps.clock, live: deps.hub, email: deps.notifier.email, config: deps.config, log: (m) => app.log.warn(m) };

  if (FEATURES.control) {
    app.get('/devices/:id/control', { schema: { params: z.object({ id }) } }, async (req) => {
      const { user } = requireAuth(req);
      return controlInfo(commandDeps, user, req.params.id);
    });
    app.post('/devices/:id/commands', {
      schema: {
        params: z.object({ id }),
        body: z.object({
          action: z.enum(['auto', 'on', 'off', 'reboot']), password: z.string().min(1).max(200),
          reason: z.string().max(400), acceptWarning: z.boolean().optional(),
        }),
      },
    }, async (req, reply) => {
      const { user } = requireRole(req, 'control');
      return reply.status(201).send({ command: await sendCommand(commandDeps, user, req.params.id, req.body) });
    });
    app.get('/commands/:id', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireAuth(req);
      const c = await deps.stores.commands.get(req.params.id);
      const dev = c ? await deps.stores.devices.getMeta(c.deviceId) : null;
      if (!c || !can(principal, 'view', dev ?? { id: c.deviceId, siteId: c.siteId })) throw new NotFoundError('Command not found.');
      return { command: toCommandDto(c) };
    });
  }

  if (FEATURES.reboot) {
    app.get('/commands/reboot-candidates', { schema: { querystring: z.object({ site: id.optional() }) } }, async (req) => {
      const { user } = requireRole(req, 'bulkCommands');
      const list = await rebootCandidates(commandDeps, user, req.query.site);
      return { count: list.length, devices: list.slice(0, 200).map((d) => ({ id: d.device.id, name: d.device.name, siteId: d.device.siteId })) };
    });
    app.post('/commands/reboot', {
      schema: { body: z.object({ siteId: id.optional(), confirmCount: z.number().int(), password: z.string().min(1).max(200), reason: z.string().max(400) }) },
    }, async (req, reply) => {
      const { user } = requireRole(req, 'bulkCommands');
      return reply.status(202).send(await rebootMany(commandDeps, user, req.body));
    });
  }

  if (FEATURES.alerts) {
    app.get('/alerts', {
      schema: {
        querystring: z.object({
          status: z.enum(['active', 'unacknowledged', 'all']).default('active'), site: id.optional(), device: id.optional(),
          page: z.coerce.number().int().min(1).max(1000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(50),
          days: z.coerce.number().int().min(1).max(90).default(30),
        }),
      },
    }, async (req) => {
      const { principal } = requireAuth(req);
      const q = req.query;
      return listAlerts(deps, principal, {
        status: q.status, page: q.page, pageSize: q.pageSize, days: q.days,
        ...(q.site ? { siteId: q.site } : {}), ...(q.device ? { deviceId: q.device } : {}),
      });
    });
    app.post('/alerts/:id/ack', { schema: { params: z.object({ id }), body: z.object({ note: z.string().max(1000) }) } }, async (req) => {
      const { user } = requireRole(req, 'acknowledgeAlerts');
      return { alert: await acknowledge(alertDeps, user, req.params.id, req.body.note) };
    });

    // Rules change what everyone is warned about, so they are an Admin setting.
    app.get('/alert-rules', async (req) => {
      requireRole(req, 'manageSettings');
      return listRules(deps);
    });
    app.put('/alert-rules/types/:typeKey', { schema: { params: z.object({ typeKey: id }), body: ruleBody } }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await saveRule(deps, user, { typeKey: req.params.typeKey }, req.body);
      return listRules(deps);
    });
    app.delete('/alert-rules/types/:typeKey', { schema: { params: z.object({ typeKey: id }) } }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await resetRule(deps, user, { typeKey: req.params.typeKey });
      return listRules(deps);
    });
    app.put('/alert-rules/devices/:deviceId', { schema: { params: z.object({ deviceId: id }), body: ruleBody } }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await saveRule(deps, user, { deviceId: req.params.deviceId }, req.body);
      return listRules(deps);
    });
    app.delete('/alert-rules/devices/:deviceId', { schema: { params: z.object({ deviceId: id }) } }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await resetRule(deps, user, { deviceId: req.params.deviceId });
      return listRules(deps);
    });
  }

  if (FEATURES.settings) {
    const settingsDto = async (): Promise<SettingsDto> => {
      const s = await deps.stores.settings.get();
      const problem = emailProblem(deps.config, deps.notifier.email);
      return {
        alertEmails: s.alertEmails,
        requireTwoStep: Boolean(s.requireTwoStep),
        email: { transport: deps.config.email.transport, from: deps.config.email.from, configured: deps.notifier.email.configured, ...(problem ? { problem } : {}) },
        commandTimeoutSec: deps.config.commands.timeoutSec,
        offlineAfter: `After ${OFFLINE_MULTIPLIER} missed reports (3 × the device’s reporting interval)`,
        seller: { name: s.seller?.name || 'KGP Inovation', address: s.seller?.address ?? '', phone: s.seller?.phone ?? '', email: s.seller?.email ?? '' },
        ...(s.updatedAt ? { updatedAt: s.updatedAt, updatedByName: s.updatedByName ?? '' } : {}),
      };
    };
    app.get('/settings', async (req) => {
      requireRole(req, 'manageSettings');
      return settingsDto();
    });
    const sellerText = (max: number) => z.string().max(max).refine((v) => !/[<>\u0000-\u0008\u000b-\u001f\u007f]/.test(v), 'No < or > or control characters.');
    app.put('/settings', {
      schema: {
        body: z.object({
          alertEmails: z.boolean(),
          requireTwoStep: z.boolean().optional(),
          seller: z.object({ name: sellerText(120).pipe(z.string().trim().min(1)), address: sellerText(400), phone: sellerText(40), email: sellerText(120) }).optional(),
        }),
      },
    }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      const now = deps.clock().toISOString();
      const prev = await deps.stores.settings.get();
      const seller = req.body.seller
        ? { name: req.body.seller.name.trim(), address: req.body.seller.address.trim(), phone: req.body.seller.phone.trim(), email: req.body.seller.email.trim() }
        : prev.seller;
      const requireTwoStep = req.body.requireTwoStep ?? Boolean(prev.requireTwoStep);
      // Otherwise the Admin would lock themselves out of this page the moment they save.
      if (requireTwoStep && !prev.requireTwoStep && !user.totpSecret) throw new InputError(['Set up your own second step in My profile first, then make it compulsory for everyone.']);
      await deps.stores.settings.put({ alertEmails: req.body.alertEmails, requireTwoStep, ...(seller ? { seller } : {}), updatedAt: now, updatedByName: user.name });
      forgetTwoStepSetting();
      const changes: string[] = [];
      if (Boolean(prev.requireTwoStep) !== requireTwoStep) changes.push(`Second step ${requireTwoStep ? 'compulsory for everyone' : 'optional'}`);
      if (prev.alertEmails !== req.body.alertEmails) changes.push(`Alert emails ${req.body.alertEmails ? 'on' : 'off'}`);
      if (req.body.seller && JSON.stringify(prev.seller ?? null) !== JSON.stringify(seller)) changes.push('Invoice details changed');
      if (changes.length) {
        await deps.stores.audit.append({ id: `set_${randomBytes(9).toString('base64url')}`, at: now, userId: user.id, userName: user.name, action: 'Settings changed', result: 'ok', detail: changes.join('; ') });
      }
      return settingsDto();
    });
    app.post('/settings/test-email', async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      if (!deps.notifier.email.configured) return { ok: false, message: emailProblem(deps.config, deps.notifier.email) ?? 'Email is not set up.' };
      const r = await deps.notifier.email.send({
        to: [user.email], subject: 'Test email from the KGP Inovation console',
        text: `Hello ${user.name},\n\nThis is a test email from the KGP Inovation console. If you can read it, alert emails can reach you.\n`,
      });
      await deps.stores.audit.append({ id: `tst_${randomBytes(9).toString('base64url')}`, at: deps.clock().toISOString(), userId: user.id, userName: user.name, action: 'Test email', result: r.ok ? 'ok' : 'failed', ...(r.ok ? {} : { detail: r.error }) });
      return r.ok
        ? { ok: true, message: deps.config.email.transport === 'outbox' ? `Saved in the development outbox for ${user.email}. It was not delivered.` : `Handed to the email service for ${user.email}. Check that inbox.` }
        : { ok: false, message: `The email service refused it: ${r.error}.` };
    });
  }

  // Development only: read what would have been emailed. Never registered in production.
  if (!deps.config.production && deps.config.email.transport === 'outbox') {
    app.get('/dev/outbox', async (req) => {
      requireRole(req, 'manageSettings');
      return { emails: await deps.stores.ephemeral.outbox(50) };
    });
  }
};
