/**
 * Phase 5: tariffs, billing, invoices, reports, CSV exports and analytics.
 * Roles are checked here; sites are checked per item in the domain layer.
 */
import { FEATURES, REPORT_KEYS } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  addTariff, billingPreview, createDraft, decideLine, deleteDraft, getInvoice, issueInvoice, listInvoices, listTariffs, recalculate, voidInvoice,
} from '../../domain/billing.ts';
import { compareDevices, energyTrend, fleetMix, invoiceCsv, monthlyReport, monthlyReportCsv, readingsCsv } from '../../domain/reports.ts';
import { buildReport, deviceComparison } from '../../domain/report-center.ts';
import { requireRole, type AppDeps } from '../app.ts';

const id = z.string().min(1).max(64);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const stamp = z.string().max(40);
const days = z.coerce.number().int();

function sendCsv(reply: { header: (k: string, v: string) => unknown }, name: string, body: string) {
  reply.header('content-type', 'text/csv; charset=utf-8');
  reply.header('content-disposition', `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"`);
  return body;
}

export const businessRoutes = (deps: AppDeps): FastifyPluginAsyncZod => async (app) => {
  const d = { ...deps, invoiceNumberFormat: deps.config.invoiceNumberFormat };

  if (FEATURES.billing) {
    app.get('/tariffs', async (req) => {
      requireRole(req, 'view');
      return { tariffs: await listTariffs(d) };
    });
    app.post('/tariffs', {
      schema: {
        body: z.object({
          effectiveFrom: z.string().max(10), ratePaisePerKwh: z.number().int(), fixedPaisePerDeviceMonth: z.number().int(),
          gst: z.object({ enabled: z.boolean(), rateBp: z.number().int(), gstin: z.string().max(15).optional(), sac: z.string().max(8).optional() }),
          note: z.string().max(200).optional(),
        }),
      },
    }, async (req) => {
      const { principal } = requireRole(req, 'manageTariff');
      return { tariffs: await addTariff(d, principal, req.body) };
    });

    app.get('/billing/preview', { schema: { querystring: z.object({ month, site: id }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return billingPreview(d, principal, req.query.site, req.query.month);
    });

    app.get('/invoices', { schema: { querystring: z.object({ month }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return { invoices: await listInvoices(d, principal, req.query.month) };
    });
    app.post('/invoices', { schema: { body: z.object({ month, siteId: id }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'generateBills');
      reply.status(201);
      return createDraft(d, principal, req.body.siteId, req.body.month);
    });
    app.get('/invoices/:id', { schema: { params: z.object({ id }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return getInvoice(d, principal, req.params.id);
    });
    app.get('/invoices/:id/csv', { schema: { params: z.object({ id }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'view');
      const inv = await getInvoice(d, principal, req.params.id);
      return sendCsv(reply, `kgp-invoice-${(inv.number ?? `draft-${inv.siteName}-${inv.month}`)}.csv`, invoiceCsv(inv));
    });
    app.post('/invoices/:id/recalculate', { schema: { params: z.object({ id }), body: z.object({ computedAt: stamp }) } }, async (req) => {
      const { principal } = requireRole(req, 'generateBills');
      return recalculate(d, principal, req.params.id, req.body.computedAt);
    });
    app.post('/invoices/:id/lines/:deviceId/decision', {
      schema: { params: z.object({ id, deviceId: id }), body: z.object({ computedAt: stamp, kind: z.enum(['bill', 'exclude', 'undo']), note: z.string().max(300) }) },
    }, async (req) => {
      const { principal } = requireRole(req, 'generateBills');
      return decideLine(d, principal, req.params.id, req.body.computedAt, req.params.deviceId, req.body.kind, req.body.note);
    });
    app.post('/invoices/:id/issue', { schema: { params: z.object({ id }), body: z.object({ computedAt: stamp }) } }, async (req) => {
      const { principal } = requireRole(req, 'generateBills');
      return issueInvoice(d, principal, req.params.id, req.body.computedAt);
    });
    app.delete('/invoices/:id', { schema: { params: z.object({ id }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'generateBills');
      await deleteDraft(d, principal, req.params.id);
      return reply.status(204).send();
    });
    app.post('/invoices/:id/void', { schema: { params: z.object({ id }), body: z.object({ reason: z.string().max(300) }) } }, async (req) => {
      const { principal } = requireRole(req, 'manageTariff');
      return voidInvoice(d, principal, req.params.id, req.body.reason);
    });
  }

  if (FEATURES.reports) {
    app.get('/reports/table/:report', {
      schema: {
        params: z.object({ report: z.enum(REPORT_KEYS) }),
        querystring: z.object({ from: z.string().max(10).optional(), to: z.string().max(10).optional(), site: id.optional(), type: id.optional(), device: id.optional(), group: z.enum(['day', 'week', 'month']).optional() }),
      },
    }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return buildReport(d, principal, req.params.report, req.query);
    });
    app.get('/reports/monthly', { schema: { querystring: z.object({ month, site: id.optional() }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return monthlyReport(d, principal, req.query.month, req.query.site);
    });
    app.get('/reports/monthly.csv', { schema: { querystring: z.object({ month, site: id.optional() }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'view');
      const r = await monthlyReport(d, principal, req.query.month, req.query.site);
      return sendCsv(reply, `kgp-monthly-report-${r.month}.csv`, monthlyReportCsv(r));
    });
    app.get('/devices/:id/readings.csv', { schema: { params: z.object({ id }), querystring: z.object({ from: stamp, to: stamp }) } }, async (req, reply) => {
      const { principal } = requireRole(req, 'view');
      const r = await readingsCsv(d, principal, req.params.id, req.query.from, req.query.to);
      return sendCsv(reply, r.name, r.body);
    });
  }

  if (FEATURES.analytics) {
    app.get('/analytics/energy', { schema: { querystring: z.object({ days, site: id.optional() }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return energyTrend(d, principal, req.query.days, req.query.site);
    });
    app.get('/analytics/fleet-mix', async (req) => {
      const { principal } = requireRole(req, 'view');
      return fleetMix(d, principal);
    });
    app.get('/analytics/devices', { schema: { querystring: z.object({ days }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return deviceComparison(d, principal, req.query.days);
    });
    app.get('/analytics/compare', { schema: { querystring: z.object({ devices: z.string().max(400), metric: z.string().max(64), days }) } }, async (req) => {
      const { principal } = requireRole(req, 'view');
      return compareDevices(d, principal, req.query.devices.split(',').filter(Boolean), req.query.metric, req.query.days);
    });
  }
};
