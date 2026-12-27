/**
 * Phase 3: device control, alerts, alert rules, settings and the development email outbox.
 * Every route checks role and site on the server.
 */
import { randomBytes } from 'node:crypto';
import { can, FEATURES, ROLES, type Role, type SettingsInput } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { acknowledge, alertDetail, commandOutcome, listAlerts, listRules, resetRule, saveRule, type AlertDeps } from '../../domain/alerts.ts';
import { controlInfo, rebootCandidates, rebootMany, sendCommand, toCommandDto, type CommandDeps } from '../../domain/commands.ts';
import { submit, type ApprovalDeps } from '../../domain/approvals.ts';
import { NotFoundError } from '../../domain/errors.ts';
import { saveLogo, saveSettings, settingsDto, type SettingsDeps } from '../../domain/settings.ts';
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

export const controlRoutes = (deps: AppDeps, approvals: ApprovalDeps): FastifyPluginAsyncZod => async (app) => {
  const commandDeps: CommandDeps = { stores: deps.stores, clock: deps.clock, publisher: deps.publisher, live: deps.hub, config: deps.config, log: (m) => app.log.warn(m) };
  const alertDeps: AlertDeps = { stores: deps.stores, clock: deps.clock, live: deps.hub, email: deps.notifier.email, ...(deps.notifier.push ? { push: deps.notifier.push } : {}), config: deps.config, log: (m) => app.log.warn(m) };
  commandDeps.onOutcome = (c, ok) => commandOutcome(alertDeps, c, ok);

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
      const { password, reason, ...input } = req.body;
      if (deps.config.approvals) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'bulk.reboot', input }, { password, reason }) });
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
    app.get('/alerts/:id', { schema: { params: z.object({ id }) } }, async (req) => alertDetail(deps, requireAuth(req).principal, req.params.id));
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
    const sd: SettingsDeps = deps;
    app.get('/settings', async (req) => {
      requireRole(req, 'manageSettings');
      return settingsDto(sd);
    });
    const sellerText = (max: number) => z.string().max(max).refine((v) => !/[<>\u0000-\u0008\u000b-\u001f\u007f]/.test(v), 'No < or > or control characters.');
    const whole = z.number().int();
    app.put('/settings', {
      schema: {
        body: z.object({
          alertEmails: z.boolean().optional(),
          alertRoles: z.array(z.enum(ROLES as [Role, ...Role[]])).max(4).optional(),
          requireTwoStep: z.boolean().optional(),
          seller: z.object({ name: sellerText(120).pipe(z.string().trim().min(1)), address: sellerText(400), phone: sellerText(40), email: sellerText(120) }).optional(),
          organisation: z.object({ name: z.string().max(200), timeZone: z.string().max(60) }).optional(),
          retention: z.object({ readingsDays: whole, summariesMonths: whole, alertsMonths: whole, messagesMonths: whole }).optional(),
          broker: z.object({ host: z.string().max(300), port: whole }).optional(),
        }),
      },
    }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await saveSettings(sd, user, req.body as SettingsInput);
      forgetTwoStepSetting();
      return settingsDto(sd);
    });
    // A picture is at most 200 KB, a third more as text.
    app.put('/settings/logo', { schema: { body: z.object({ data: z.string().max(280_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).nullable() }) } }, async (req) => {
      const { user } = requireRole(req, 'manageSettings');
      await saveLogo(deps, user, req.body.data);
      return settingsDto(sd);
    });
    // Public: the sign-in page shows it. The type is what the server found in the bytes, never SVG.
    app.get('/org/logo', async (_req, reply) => {
      const logo = await deps.stores.settings.logo();
      if (!logo) return reply.status(404).send({ code: 'NOT_FOUND', message: 'No logo is set.' });
      return reply.header('content-type', logo.type).header('content-security-policy', "default-src 'none'").send(Buffer.from(logo.data, 'base64'));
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
