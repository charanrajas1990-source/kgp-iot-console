/** Scope 8: approval requests, decisions, and what the bell shows. */
import { FEATURES } from '@kgp/shared';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { decide, getApproval, listApprovals, notices, type ApprovalDeps } from '../../domain/approvals.ts';
import { requireAuth, requireRole } from '../app.ts';

const params = z.object({ id: z.string().min(1).max(64).regex(/^[\w-]+$/) });

export const approvalRoutes = (d: ApprovalDeps): FastifyPluginAsyncZod => async (app) => {
  if (!FEATURES.approvals) return;
  app.get('/notices', async (req) => notices(d, requireAuth(req).user));
  app.get('/approvals', { schema: { querystring: z.object({ status: z.enum(['pending', 'approved', 'rejected', 'expired']).default('pending') }) } },
    async (req) => ({ approvals: await listApprovals(d, requireAuth(req).user, req.query.status) }));
  app.get('/approvals/:id', { schema: { params } }, async (req) => ({ approval: await getApproval(d, requireAuth(req).user, req.params.id) }));
  app.post('/approvals/:id/approve', { schema: { params, body: z.object({ password: z.string().max(200) }) } },
    async (req) => ({ approval: await decide(d, requireRole(req, 'approve').user, req.params.id, { approve: true, password: req.body.password }) }));
  app.post('/approvals/:id/reject', { schema: { params, body: z.object({ reason: z.string().max(400) }) } },
    async (req) => ({ approval: await decide(d, requireRole(req, 'approve').user, req.params.id, { approve: false, reason: req.body.reason }) }));
};
