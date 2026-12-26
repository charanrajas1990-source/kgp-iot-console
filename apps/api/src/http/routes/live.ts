import { randomBytes } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { LiveEvent } from '@kgp/shared';
import { redeemWsTicket } from '../../domain/auth.ts';
import { LiveHub } from '../../live/push.ts';
import { requireAuth, type AppDeps } from '../app.ts';

interface Poller { userId: string; events: LiveEvent[]; seenAt: number; remove: () => void }
const POLLER_IDLE_MS = 60_000;
const POLLER_MAX_EVENTS = 500;

/** Browser live updates. Authenticated by a 30-second single-use ticket from POST /api/ws-ticket. */
export const liveRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const hub = deps.hub;

  // Demo only (Vercel): the browser asks every few seconds instead of keeping a WebSocket open. Each
  // poller is a connection in the same hub, so the same per-site filter applies to every event.
  if (deps.config.demo && hub instanceof LiveHub) {
    const pollers = new Map<string, Poller>();
    app.post('/live/poll', async (req) => {
      const { user } = requireAuth(req);
      const now = deps.clock().getTime();
      for (const [id, p] of pollers) if (now - p.seenAt > POLLER_IDLE_MS) { p.remove(); pollers.delete(id); }
      const asked = (req.body as { id?: unknown } | undefined)?.id;
      let id = typeof asked === 'string' ? asked : '';
      let p = pollers.get(id);
      if (!p || p.userId !== user.id) {
        // New, expired, closed after a role or site change, or started on another instance.
        id = randomBytes(12).toString('base64url');
        const events: LiveEvent[] = [];
        const poller: Poller = { userId: user.id, events, seenAt: now, remove: () => {} };
        poller.remove = hub.add({
          userId: user.id, siteIds: user.siteIds,
          send: (ev) => { if (events.length < POLLER_MAX_EVENTS) events.push(ev); },
          close: () => { poller.remove(); pollers.delete(id); },
        });
        pollers.set(id, poller);
        return { id, serverTime: deps.clock().toISOString(), events: [] };
      }
      p.seenAt = now;
      hub.flush();
      const events = p.events.splice(0);
      return { id, serverTime: deps.clock().toISOString(), events };
    });
  }

  // In AWS, browsers connect to API Gateway WebSocket instead (src/aws/ws.ts); there is no /api/ws.
  if (!hub.add) return;
  const add = hub.add.bind(hub);
  app.get('/ws', { websocket: true }, async (socket, req) => {
    const ticket = (req.query as Record<string, string | undefined>).ticket;
    const user = await redeemWsTicket(deps, ticket);
    if (!user) {
      socket.close(4401, 'Sign in again');
      return;
    }
    const remove = add({
      userId: user.id,
      siteIds: user.siteIds,
      close: () => socket.close(4401, 'Sign in again'),
      send: (event) => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(event)); },
    });
    socket.on('close', remove);
    socket.on('error', remove);
    // Clients only send pings; anything else is ignored.
    socket.on('message', (raw: Buffer) => {
      const m = raw.toString();
      if (m === 'ping') socket.send('{"type":"pong"}');
      else if (m === 'hello') socket.send(JSON.stringify({ type: 'hello', serverTime: deps.clock().toISOString() }));
    });
    socket.send(JSON.stringify({ type: 'hello', serverTime: deps.clock().toISOString() }));
  });
};
