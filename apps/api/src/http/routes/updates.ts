/** Scope 2: firmware library, pushing updates, and the download that only a device can use. */
import { FEATURES, FIRMWARE_MAX_BYTES } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { submit, type ApprovalDeps } from '../../domain/approvals.ts';
import { confirmed } from '../../domain/confirm.ts';
import { candidates, changeUpdate, deleteFirmware, downloadFirmware, getUpdate, listFirmware, listUpdates, startUpdate, uploadFirmware } from '../../domain/updates.ts';
import { requireRole, type AppDeps } from '../app.ts';

const id = z.string().min(1).max(80).regex(/^[\w.-]+$/);
const confirm = z.object({ password: z.string().max(200), reason: z.string().max(400) });
const target = z.object({ deviceIds: z.array(id).min(1).max(5000).optional(), siteId: id.optional() });

export const updateRoutes = (deps: AppDeps, d: ApprovalDeps): FastifyPluginAsyncZod => async (app) => {
  if (!FEATURES.ota) return;
  app.get('/firmware', async (req) => { requireRole(req, 'ota'); return { firmware: await listFirmware(d) }; });
  app.post('/firmware', {
    bodyLimit: Math.ceil(FIRMWARE_MAX_BYTES / 3) * 4 + 10_000,
    schema: { body: z.object({ typeKey: id, version: z.string().max(40), notes: z.string().max(4000), fileName: z.string().max(400), data: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'The file could not be read.') }) },
  }, async (req, reply) => reply.status(201).send({ firmware: await uploadFirmware(d, requireRole(req, 'ota').user, req.body) }));
  app.delete('/firmware/:id', { schema: { params: z.object({ id }) } }, async (req) => ({ firmware: await deleteFirmware(d, requireRole(req, 'ota').user, req.params.id) }));
  app.get('/firmware/:id/devices', { schema: { params: z.object({ id }) } }, async (req) => candidates(d, requireRole(req, 'ota').user, req.params.id));

  app.get('/updates', async (req) => ({ updates: await listUpdates(d, requireRole(req, 'ota').user) }));
  app.get('/updates/:id', { schema: { params: z.object({ id }) } }, async (req) => ({ update: await getUpdate(d, requireRole(req, 'ota').user, req.params.id) }));
  app.post('/updates', {
    schema: { body: z.object({ firmwareId: id, target, testDeviceIds: z.array(id).max(5000).optional(), waitMin: z.number(), confirm }) },
  }, async (req, reply) => {
    const { user } = requireRole(req, 'ota');
    const { confirm: c, ...input } = req.body;
    if (deps.config.approvals) return reply.status(202).send({ approval: await submit(d, user, { kind: 'ota.push', input }, c) });
    return reply.status(201).send({ update: await startUpdate(d, user, input, c) });
  });
  // Releasing the rest, retrying and stopping belong to a push that was approved already: password and reason only.
  app.post('/updates/:id/:what', {
    schema: { params: z.object({ id, what: z.enum(['release', 'retry', 'cancel']) }), body: z.object({ deviceIds: z.array(id).max(5000).optional(), confirm }) },
  }, async (req) => {
    const { user } = requireRole(req, 'ota');
    const reason = await confirmed(d, user.id, req.body.confirm, { action: 'Update changed' });
    return { update: await changeUpdate(d, user, req.params.id, req.params.what, reason, req.body.deviceIds) };
  });

  /**
   * For devices only (scope OTA-04, SEC-06): the address holds a secret made for one device and one
   * try, is sent only to that device, and stops working when the update ends or its time is up.
   */
  app.get('/fw/:job/:device/:secret', { schema: { params: z.object({ job: id, device: id, secret: z.string().regex(/^[\w-]{43}$/) }) }, logLevel: 'silent' }, async (req, reply) => {
    const r = await downloadFirmware(d, req.params.job, req.params.device, req.params.secret);
    if (!r) return reply.status(404).send({ code: 'NOT_FOUND', message: 'Not found.' });
    return reply.header('content-type', 'application/octet-stream').header('cache-control', 'no-store').header('x-sha256', r.firmware.sha256).send(r.file);
  });
};
