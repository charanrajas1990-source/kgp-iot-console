import { can, DEVICE_TYPES, getType } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { effectiveRule, rulesNow } from '../../domain/alerts.ts';
import { listFleet, loadVisibleDevices, toFleetDevice } from '../../domain/fleet.ts';
import { getReadings } from '../../domain/readings.ts';
import { HttpError, requireAuth, type AppDeps } from '../app.ts';

const NOT_FOUND = () => new HttpError(404, 'NOT_FOUND', 'This device does not exist, or you do not have access to its site.');

export const fleetRoutes = (deps: AppDeps): FastifyPluginAsyncZod => async (app) => {
  app.get('/device-types', async () => ({ types: Object.values(DEVICE_TYPES) }));

  app.get('/sites', async (req) => {
    const { principal } = requireAuth(req);
    const { sites } = await loadVisibleDevices(deps.stores, principal, deps.clock());
    return { sites: sites.map((s) => ({ id: s.id, name: s.name, order: s.order })) };
  });

  app.get('/fleet', {
    schema: {
      querystring: z.object({
        site: z.string().max(64).optional(),
        type: z.string().max(64).optional(),
        status: z.enum(['online', 'offline', 'never']).optional(),
        network: z.enum(['WiFi', 'LTE']).optional(),
        attention: z.enum(['1', 'true']).optional(),
        q: z.string().max(100).optional(),
        page: z.coerce.number().int().min(1).default(1),
        pageSize: z.coerce.number().int().min(1).max(200).default(50),
      }),
    },
  }, async (req) => {
    const { principal } = requireAuth(req);
    const q = req.query;
    return listFleet(deps.stores, principal, {
      ...(q.site ? { siteId: q.site } : {}), ...(q.type ? { typeKey: q.type } : {}), ...(q.status ? { status: q.status } : {}),
      ...(q.network ? { network: q.network } : {}), ...(q.attention ? { attention: true } : {}), ...(q.q ? { q: q.q } : {}),
      page: q.page, pageSize: q.pageSize,
    }, deps.clock());
  });

  /** Everything the network line diagram needs, built from the database (never hardcoded). */
  app.get('/network', async (req) => {
    const { principal } = requireAuth(req);
    const now = deps.clock();
    const { sites, devices } = await loadVisibleDevices(deps.stores, principal, now);
    return {
      generatedAt: now.toISOString(),
      sites: sites.map((s) => ({
        id: s.id, name: s.name, order: s.order,
        stops: devices.filter((d) => d.siteId === s.id).sort((a, b) => a.network.localeCompare(b.network) || a.name.localeCompare(b.name)),
      })),
    };
  });

  app.get('/devices/:id', { schema: { params: z.object({ id: z.string().max(64) }) } }, async (req) => {
    const { principal } = requireAuth(req);
    const found = await deps.stores.devices.get(req.params.id);
    if (!found || !can(principal, 'view', found.device.siteId)) throw NOT_FOUND();
    const sites = await deps.stores.sites.list();
    const siteName = sites.find((s) => s.id === found.device.siteId)?.name ?? '';
    return { device: toFleetDevice(found, siteName, deps.clock(), effectiveRule(await rulesNow(deps), found.device)), commandMode: found.device.commandMode, lastAt: found.state.lastAt ?? null };
  });

  app.get('/devices/:id/readings', {
    schema: {
      params: z.object({ id: z.string().max(64) }),
      querystring: z.object({
        metric: z.string().max(64),
        from: z.iso.datetime(),
        to: z.iso.datetime(),
        resolution: z.enum(['auto', 'raw', 'hour', 'day']).default('auto'),
      }),
    },
  }, async (req) => {
    const { principal } = requireAuth(req);
    const device = await deps.stores.devices.getMeta(req.params.id);
    if (!device || !can(principal, 'view', device.siteId)) throw NOT_FOUND();
    const type = getType(device.typeKey);
    const metric = type?.metrics.find((m) => m.key === req.query.metric && m.kind === 'number');
    if (!metric) throw new HttpError(400, 'BAD_METRIC', 'This reading has no history chart.');
    const from = new Date(req.query.from);
    const to = new Date(req.query.to);
    if (!(from < to)) throw new HttpError(400, 'BAD_RANGE', 'The start must be before the end.');
    if (to.getTime() - from.getTime() > 400 * 24 * 3600_000) throw new HttpError(400, 'BAD_RANGE', 'Choose a range of 400 days or less.');
    return getReadings(deps.stores, device.id, metric.key, from, to, req.query.resolution);
  });
};
