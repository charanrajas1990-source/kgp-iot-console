import type { FastifyPluginAsync } from 'fastify';
import { redeemWsTicket } from '../../domain/auth.ts';
import type { AppDeps } from '../app.ts';

/** Browser live updates. Authenticated by a 30-second single-use ticket from POST /api/ws-ticket. */
export const liveRoutes = (deps: AppDeps): FastifyPluginAsync => async (app) => {
  const hub = deps.hub;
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
