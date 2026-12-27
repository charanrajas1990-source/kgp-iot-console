import type { FastifyPluginAsync } from 'fastify';
import { redeemWsTicket } from '../../domain/auth.ts';
import { liveDeviceIds } from '../../domain/fleet.ts';
import { requireAuth, type AppDeps } from '../app.ts';

/** Browser live updates. Authenticated by a 30-second single-use ticket from POST /api/ws-ticket. */
export const liveRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const hub = deps.hub;

  // Where the server cannot hold a WebSocket open (Vercel): the browser asks every few seconds instead. The
  // person's sites come from their session on every request, so the site filter is always current.
  const { liveLog } = deps;
  if (liveLog) {
    app.post('/live/poll', async (req) => {
      const { user } = requireAuth(req);
      const asked = (req.body as { cursor?: unknown } | undefined)?.cursor;
      const cursor = typeof asked === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z(#[\w-]+)?$/.test(asked) ? asked : undefined;
      const deviceIds = await liveDeviceIds(deps.stores, user);
      const r = await liveLog.since(cursor, { siteIds: user.siteIds, ...(deviceIds ? { deviceIds } : {}) });
      return { cursor: r.cursor, serverTime: deps.clock().toISOString(), events: r.events };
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
    const deviceIds = await liveDeviceIds(deps.stores, user);
    const remove = add({
      userId: user.id,
      siteIds: user.siteIds,
      ...(deviceIds ? { deviceIds } : {}),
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
