/** Scope 1.7–1.10: schedules, scheduled reboots, reporting speeds, Live view and automation rules. */
import { FEATURES } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  automationOptions, autoRuleRuns, cancelScheduledReboot, deleteAutoRule, deleteSchedule, listAutoRules, listScheduledReboots, listSchedules,
  listTypeIntervals, saveAutoRule, saveSchedule, saveTypeInterval, scheduleCalendar, scheduleReboot, startLiveView, type AutomationDeps,
} from '../../domain/automation.ts';
import { submit, type ApprovalDeps } from '../../domain/approvals.ts';
import { requireAuth, requireRole, type AppDeps } from '../app.ts';

const id = z.string().min(1).max(64).regex(/^[\w-]+$/);
const params = z.object({ id });
const confirm = z.object({ password: z.string().max(200), reason: z.string().max(400) });
const confirmBody = z.object({ confirm });
const time = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('fixed'), time: z.string().max(5) }),
  z.object({ kind: z.literal('sunrise'), offsetMin: z.number() }),
  z.object({ kind: z.literal('sunset'), offsetMin: z.number() }),
]);
const schedule = z.object({
  name: z.string().max(200),
  target: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('device'), deviceId: id }),
    z.object({ kind: z.literal('type'), typeKey: id, siteId: id.optional() }),
    z.object({ kind: z.literal('site'), siteId: id }),
  ]),
  days: z.array(z.number().int()).max(14),
  on: time, off: time,
  exceptions: z.array(z.object({ date: z.string().max(10), on: time.optional(), off: time.optional(), note: z.string().max(200).optional() })).max(100),
  enabled: z.boolean(),
  from: z.string().max(10).optional(),
  until: z.string().max(10).optional(),
  confirm,
});
const rule = z.object({
  name: z.string().max(200), enabled: z.boolean(), deviceId: id, metric: z.string().max(40),
  op: z.enum(['<', '<=', '>', '>=', '=', '!=']), value: z.union([z.number(), z.string().max(100)]), forSec: z.number(), cooldownSec: z.number(),
  action: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('command'), deviceId: id, command: z.enum(['on', 'off']), undoAfterMin: z.number().optional() }),
    z.object({ kind: z.literal('alert'), roles: z.array(z.enum(['Admin', 'Vendor', 'Operator', 'Viewer'])).max(4), message: z.string().max(400) }),
  ]),
  confirm,
});

export const automationRoutes = (deps: AppDeps, approvals: ApprovalDeps): FastifyPluginAsyncZod => async (app) => {
  const d: AutomationDeps = {
    stores: deps.stores, clock: deps.clock, publisher: deps.publisher, live: deps.hub, email: deps.notifier.email, config: deps.config, log: (m) => app.log.warn(m),
  };

  app.get('/automation/options', async (req) => automationOptions(d, requireAuth(req).user));

  if (FEATURES.schedules) {
    app.get('/schedules', async (req) => listSchedules(d, requireAuth(req).user));
    app.get('/schedules/calendar', { schema: { querystring: z.object({ month: z.string().max(7) }) } }, async (req) => ({ days: await scheduleCalendar(d, requireAuth(req).user, req.query.month) }));
    app.post('/schedules', { schema: { body: schedule } }, async (req, reply) => reply.status(201).send(await saveSchedule(d, requireRole(req, 'editSchedules').user, undefined, req.body)));
    app.put('/schedules/:id', { schema: { params, body: schedule } }, async (req) => saveSchedule(d, requireRole(req, 'editSchedules').user, req.params.id, req.body));
    app.post('/schedules/:id/delete', { schema: { params, body: confirmBody } }, async (req) => {
      await deleteSchedule(d, requireRole(req, 'editSchedules').user, req.params.id, req.body.confirm);
      return { ok: true };
    });

    app.get('/reboots/scheduled', async (req) => ({ reboots: await listScheduledReboots(d, requireAuth(req).user) }));
    app.post('/reboots/scheduled', {
      schema: { body: z.object({ deviceId: id.optional(), siteId: id.optional(), typeKey: id.optional(), at: z.string().max(40), confirm }) },
    }, async (req, reply) => {
      const { user } = requireRole(req, 'reboot');
      const { confirm: c, deviceId, ...input } = req.body;
      if (deps.config.approvals && !deviceId) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'bulk.schedule', input }, c) });
      return reply.status(201).send({ reboot: await scheduleReboot(d, user, req.body) });
    });
    app.post('/reboots/scheduled/:id/cancel', { schema: { params, body: confirmBody } }, async (req) => {
      await cancelScheduledReboot(d, requireRole(req, 'reboot').user, req.params.id, req.body.confirm);
      return { ok: true };
    });
  }

  if (FEATURES.intervals) {
    app.get('/intervals', async (req) => { requireRole(req, 'manageSettings'); return { types: await listTypeIntervals(d) }; });
    app.put('/intervals/:id', {
      schema: { params, body: z.object({ plan: z.object({ liveSec: z.number(), idleSec: z.number(), liveFrom: z.string().max(5).optional(), liveTo: z.string().max(5).optional() }).nullable(), confirm }) },
    }, async (req) => saveTypeInterval(d, requireRole(req, 'manageSettings').user, req.params.id, req.body.plan, req.body.confirm));
    app.post('/devices/:id/live-view', { schema: { params, body: z.object({ minutes: z.number().int() }) } },
      async (req) => startLiveView(d, requireRole(req, 'control').user, req.params.id, req.body.minutes));
  }

  if (FEATURES.automation) {
    app.get('/automation/rules', async (req) => listAutoRules(d, requireRole(req, 'viewAutomation').user));
    app.post('/automation/rules', { schema: { body: rule } }, async (req, reply) => reply.status(201).send({ rule: await saveAutoRule(d, requireRole(req, 'editAutomation').user, undefined, req.body) }));
    app.put('/automation/rules/:id', { schema: { params, body: rule } }, async (req) => ({ rule: await saveAutoRule(d, requireRole(req, 'editAutomation').user, req.params.id, req.body) }));
    app.post('/automation/rules/:id/delete', { schema: { params, body: confirmBody } }, async (req) => {
      await deleteAutoRule(d, requireRole(req, 'editAutomation').user, req.params.id, req.body.confirm);
      return { ok: true };
    });
    app.get('/automation/rules/:id/runs', { schema: { params } }, async (req) => ({ runs: await autoRuleRuns(d, requireRole(req, 'viewAutomation').user, req.params.id) }));
  }
};
