/**
 * Phase 2: device management, sites, users, discovered devices, audit log and live messages.
 * Every route checks the role first, then the site of each item it touches (in the domain layer).
 */
import { ownBroker } from '../../config.ts';
import { randomBytes } from 'node:crypto';
import { FEATURES, ROLES, type MessageDto } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { auditCsv, auditPage, queryAudit } from '../../domain/audit-log.ts';
import {
  createDevice, deleteDevice, deviceStarterCode, exportDevices, connectionInfo, getManagedDevice, newConnectionPassword, importDevices, importTemplate, listManagedDevices, setArchived, setDevicePhoto, updateDevice,
} from '../../domain/devices.ts';
import { listDiscovered, setDiscoveredStatus } from '../../domain/discovered.ts';
import { createSite, deleteSite, listSitesAdmin, updateSite } from '../../domain/sites.ts';
import { createUser, listUsers, resetPassword, resetTwoStep, setUserDisabled, updateUser, userFormOptions } from '../../domain/users.ts';
import { submit, type ApprovalDeps } from '../../domain/approvals.ts';
import { requireRole, type AppDeps } from '../app.ts';

const id = z.string().min(1).max(64);
const BASE64 = z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/);
const text = (max: number) => z.string().max(max);

const deviceInput = z.object({
  name: text(200),
  slug: text(64).optional(),
  typeKey: text(64),
  siteId: text(64),
  network: z.enum(['WiFi', 'LTE']),
  vendor: text(200).optional(),
  expectedIntervalSec: z.number().int(),
  commandMode: z.enum(['legacy', 'json']),
  capabilities: z.object({ reboot: z.boolean(), ota: z.boolean().optional() }),
  lat: z.number().nullable().optional(),
  lng: z.number().nullable().optional(),
  idleIntervalSec: z.number().int().nullable().optional(),
  liveFrom: z.string().max(5).nullable().optional(),
  liveTo: z.string().max(5).nullable().optional(),
  confirm: z.object({ password: text(200), reason: text(400) }).optional(),
});
const confirmBody = z.object({ password: text(200), reason: text(400) });
const position = z.object({ lat: z.number(), lng: z.number() }).nullable().optional();

const deviceFile = z.object({
  format: z.literal('kgp-console-devices'),
  version: z.literal(1),
  exportedAt: z.string().max(40).optional(),
  devices: z.array(z.object({
    name: text(200),
    slug: text(64).optional(),
    type: text(64),
    site: text(200),
    network: z.enum(['WiFi', 'LTE']),
    vendor: text(200).optional(),
    intervalSeconds: z.number().int().optional(),
    commandMode: z.enum(['legacy', 'json']).optional(),
    canReboot: z.boolean().optional(),
    latitude: z.number().optional(),
    longitude: z.number().optional(),
  })).max(500),
});

const siteIds = z.union([z.literal('*'), z.array(text(64)).max(200)]);

export const manageRoutes = (deps: AppDeps, approvals: ApprovalDeps): FastifyPluginAsyncZod => async (app) => {
  const userDeps = { ...deps, hub: deps.hub };

  // ---------- devices ----------
  if (FEATURES.deviceManagement) {
    app.get('/manage/devices', async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { devices: await listManagedDevices(deps, principal) };
    });
    app.get('/manage/devices/export', { schema: { querystring: z.object({ archived: z.enum(['0', '1']).default('0') }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'manageDevices');
      const file = await exportDevices(deps, principal, req.query.archived === '1');
      reply.header('content-disposition', `attachment; filename="kgp-devices-${new Date().toISOString().slice(0, 10)}.json"`);
      return file;
    });
    app.get('/manage/devices/template', async (req, reply) => {
      requireRole(req, 'manageDevices');
      reply.header('content-disposition', 'attachment; filename="kgp-devices-template.json"');
      return importTemplate();
    });
    app.post('/manage/devices/import', { schema: { body: z.object({ dryRun: z.boolean(), file: deviceFile, confirm: confirmBody.optional() }) } }, async (req, reply) => {
      const { principal, user } = requireRole(req, 'manageDevices');
      if (deps.config.approvals && !req.body.dryRun) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'device.import', file: req.body.file }, req.body.confirm) });
      return importDevices(deps, principal, req.body.file, req.body.dryRun, req.body.confirm);
    });
    app.post('/manage/devices/:id/delete', { schema: { params: z.object({ id }), body: confirmBody } }, async (req, reply) => {
      const { principal, user } = requireRole(req, 'manageDevices');
      if (deps.config.approvals) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'device.delete', deviceId: req.params.id }, req.body) });
      await deleteDevice(deps, principal, req.params.id, req.body);
      return { ok: true };
    });
    app.get('/manage/devices/:id', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { device: await getManagedDevice(deps, principal, req.params.id) };
    });
    app.post('/manage/devices', { schema: { body: deviceInput, querystring: z.object({ check: z.enum(['1']).optional() }) } }, async (req, reply) => {
      const { principal, user } = requireRole(req, 'manageDevices');
      if (deps.config.approvals && req.query.check !== '1') {
        const { confirm, ...input } = req.body;
        return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'device.add', input }, confirm) });
      }
      const device = await createDevice(deps, principal, req.body, { checkOnly: req.query.check === '1' });
      if (!device) return { ok: true };
      return reply.status(201).send({ device });
    });
    app.put('/manage/devices/:id', { schema: { params: z.object({ id }), body: deviceInput } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { device: await updateDevice(deps, principal, req.params.id, req.body) };
    });
    app.put('/manage/devices/:id/photo', { schema: { params: z.object({ id }), body: z.object({ photo: z.object({ full: BASE64.max(350_000), small: BASE64.max(45_000) }).nullable() }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { device: await setDevicePhoto(deps, principal, req.params.id, req.body.photo) };
    });
    if (ownBroker(deps.config)) {
      app.get('/manage/devices/:id/connection', { schema: { params: z.object({ id }) } }, async (req) => {
        const { principal } = requireRole(req, 'manageDevices');
        return { password: await connectionInfo(deps, principal, req.params.id) };
      });
      app.post('/manage/devices/:id/connection', { schema: { params: z.object({ id }), body: confirmBody.extend({ devicePassword: text(200).optional() }) } }, async (req) => {
        const { principal } = requireRole(req, 'manageDevices');
        const { devicePassword, ...confirmation } = req.body;
        return newConnectionPassword(deps, principal, req.params.id, confirmation, devicePassword);
      });
    }
    app.post('/manage/devices/:id/archive', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { device: await setArchived(deps, principal, req.params.id, true) };
    });
    app.post('/manage/devices/:id/restore', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { device: await setArchived(deps, principal, req.params.id, false) };
    });
  }

  // ---------- sites ----------
  if (FEATURES.sites) {
    const siteBody = z.object({ name: text(200), order: z.number().int().optional(), position });
    app.get('/manage/sites', async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { sites: await listSitesAdmin(deps, principal) };
    });
    app.post('/manage/sites', { schema: { body: siteBody } }, async (req, reply) => {
      const { principal } = requireRole(req, 'manageSettings');
      return reply.status(201).send({ site: await createSite(deps, principal, req.body.name, req.body.order, req.body.position) });
    });
    app.put('/manage/sites/:id', {
      schema: { params: z.object({ id }), body: z.object({ name: text(200), order: z.number().int(), billingName: text(200).optional(), billingAddress: text(400).optional(), position }) },
    }, async (req) => {
      const { principal } = requireRole(req, 'manageSettings');
      const b = req.body;
      return { site: await updateSite(deps, principal, req.params.id, b.name, b.order, b.billingName === undefined && b.billingAddress === undefined ? undefined : { name: b.billingName ?? '', address: b.billingAddress ?? '' }, b.position) };
    });
    app.delete('/manage/sites/:id', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageSettings');
      await deleteSite(deps, principal, req.params.id);
      return { ok: true };
    });
  }

  // ---------- discovered devices ----------
  if (FEATURES.discovered) {
    app.get('/manage/discovered', async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      return { discovered: await listDiscovered(deps, principal) };
    });
    app.post('/manage/discovered/:slug/ignore', { schema: { params: z.object({ slug: id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      await setDiscoveredStatus(deps, principal, req.params.slug, 'ignored');
      return { ok: true };
    });
    app.post('/manage/discovered/:slug/unignore', { schema: { params: z.object({ slug: id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageDevices');
      await setDiscoveredStatus(deps, principal, req.params.slug, 'new');
      return { ok: true };
    });
  }

  // ---------- users ----------
  if (FEATURES.users) {
    const role = z.enum(ROLES as [string, ...string[]]).transform((r) => r as (typeof ROLES)[number]);
    app.get('/manage/users', async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return { users: await listUsers(deps, principal) };
    });
    const person = { name: text(200), phone: z.string().max(30).optional(), role, siteIds, deviceIds: z.array(text(64)).max(500).optional(), vendor: z.string().max(100).optional(), alertEmails: z.boolean().optional(), confirm: confirmBody.optional() };
    app.get('/manage/users/options', async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return userFormOptions(deps, principal);
    });
    app.post('/manage/users', { schema: { body: z.object({ ...person, email: text(200) }) } }, async (req, reply) => {
      const { principal, user } = requireRole(req, 'manageUsers');
      const { confirm, ...input } = req.body;
      if (deps.config.approvals) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'user.create', input }, confirm) });
      return reply.status(201).send(await createUser(userDeps, principal, input, confirm));
    });
    app.put('/manage/users/:id', { schema: { params: z.object({ id }), body: z.object(person) } }, async (req, reply) => {
      const { principal, user } = requireRole(req, 'manageUsers');
      const { confirm, ...input } = req.body;
      // Only a change of role needs a second person; a name or a location does not.
      const now = deps.config.approvals ? await deps.stores.users.get(req.params.id) : null;
      if (now && now.role !== input.role) return reply.status(202).send({ approval: await submit(approvals, user, { kind: 'user.role', userId: req.params.id, input }, confirm) });
      return { user: await updateUser(userDeps, principal, req.params.id, input, confirm, deps.config.approvals) };
    });
    app.post('/manage/users/:id/disable', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return { user: await setUserDisabled(userDeps, principal, req.params.id, true) };
    });
    app.post('/manage/users/:id/enable', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return { user: await setUserDisabled(userDeps, principal, req.params.id, false) };
    });
    app.post('/manage/users/:id/reset-two-step', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return { user: await resetTwoStep(userDeps, principal, req.params.id) };
    });
    app.post('/manage/users/:id/reset-password', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageUsers');
      return resetPassword(userDeps, principal, req.params.id);
    });
  }

  // ---------- audit log ----------
  if (FEATURES.auditScreen) {
    const filters = z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
      from: z.string().max(10).optional(),
      to: z.string().max(10).optional(),
      action: text(100).optional(),
      result: z.enum(['ok', 'denied', 'failed']).optional(),
      user: text(100).optional(),
      device: text(100).optional(),
      q: text(100).optional(),
    });
    const pick = (q: z.infer<typeof filters>) => Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && v !== ''));
    app.get('/manage/audit', {
      schema: { querystring: filters.extend({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(50) }) },
    }, async (req) => {
      const { principal } = requireRole(req, 'viewAudit');
      const { page, pageSize, ...f } = req.query;
      return auditPage(deps, principal, pick(f), page, pageSize);
    });
    const exported = (principal: { id: string; name: string }, r: { month: string; entries: unknown[] }) => deps.stores.audit.append({
      id: randomBytes(9).toString('base64url'), at: deps.clock().toISOString(), userId: principal.id, userName: principal.name,
      action: 'Audit log exported', result: 'ok', detail: `${r.month}, ${r.entries.length} rows`,
    });
    // Everything that fits the filters, for the Excel and PDF files made in the browser (scope AUD-09).
    app.get('/manage/audit/export', { schema: { querystring: filters } }, async (req) => {
      const { principal } = requireRole(req, 'viewAudit');
      const r = await queryAudit(deps, principal, pick(req.query));
      await exported(principal, r);
      return { month: r.month, entries: r.entries, truncated: r.truncated };
    });
    app.get('/manage/audit.csv', { schema: { querystring: filters } }, async (req, reply) => {
      const { principal } = requireRole(req, 'viewAudit');
      const r = await queryAudit(deps, principal, pick(req.query));
      await exported(principal, r);
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', `attachment; filename="kgp-audit-${r.month.replaceAll(' ', '-')}.csv"`);
      return auditCsv(r.entries);
    });
  }

  // ---------- live messages (hardware debugging) ----------
  if (FEATURES.liveMessages) {
    app.get('/manage/messages', {
      schema: {
        querystring: z.object({
          minutes: z.coerce.number().int().min(1).max(60).default(10),
          limit: z.coerce.number().int().min(1).max(500).default(200),
          result: z.enum(['accepted', 'partial', 'rejected', 'duplicate', 'discovered', 'older']).optional(),
          q: text(100).optional(),
        }),
      },
    }, async (req) => {
      requireRole(req, 'viewLiveMessages');
      const { minutes, limit, result, q } = req.query;
      const now = deps.clock();
      // Counts come from the stored message log, not from memory, so they are right whichever
      // server (or Lambda) handled the messages.
      const raw = await deps.stores.ephemeral.recentMessages(now, minutes, 2000);
      const count = (r: string) => raw.filter((m) => (m as MessageDto).result === r).length;
      const health = {
        ...(raw[0] ? { lastMessageAt: (raw[0] as MessageDto).at } : {}),
        accepted: count('accepted') + count('partial') + count('older'), rejected: count('rejected'), duplicates: count('duplicate'), discovered: count('discovered'),
        minutes, capped: raw.length >= 2000,
      };
      const needle = q?.toLowerCase();
      const messages = (raw as MessageDto[])
        .filter((m) => !result || m.result === result)
        .filter((m) => !needle || m.topic.toLowerCase().includes(needle) || m.body.toLowerCase().includes(needle))
        .slice(0, limit);
      return { messages, generatedAt: now.toISOString(), health };
    });
    /** Rejected and partly rejected messages from the last 24 hours. */
    app.get('/manage/messages/rejected', async (req) => {
      requireRole(req, 'viewLiveMessages');
      const now = deps.clock();
      const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
      const days = [...new Set([now.toISOString().slice(0, 10), since.slice(0, 10)])];
      const lists = await Promise.all(days.map((d) => deps.stores.ephemeral.rejectedOn(d, 500)));
      const messages = (lists.flat() as MessageDto[]).filter((m) => m.at >= since).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 500);
      return { since, messages };
    });
  }
};
