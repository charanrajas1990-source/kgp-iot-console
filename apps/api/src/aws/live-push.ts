import { ApiGatewayManagementApiClient, DeleteConnectionCommand, PostToConnectionCommand } from '@aws-sdk/client-apigatewaymanagementapi';
import type { AlertDto, CommandDto, LiveEvent } from '@kgp/shared';
import { reaches, type LiveHubLike, type LiveReading } from '../live/push.ts';
import type { EphemeralRepo, WsConnection } from '../store/ephemeral.ts';

/** Sends to one browser connection. `gone` means the browser has left; its record is then removed. */
export interface WsSender {
  post(connectionId: string, data: string): Promise<'ok' | 'gone'>;
  close(connectionId: string): Promise<void>;
}

export class ApiGatewaySender implements WsSender {
  private client: ApiGatewayManagementApiClient;
  constructor(endpoint: string, region: string) {
    this.client = new ApiGatewayManagementApiClient({ endpoint, region });
  }

  async post(connectionId: string, data: string): Promise<'ok' | 'gone'> {
    try {
      await this.client.send(new PostToConnectionCommand({ ConnectionId: connectionId, Data: Buffer.from(data) }));
      return 'ok';
    } catch (err) {
      if ((err as { name?: string }).name === 'GoneException') return 'gone';
      throw err;
    }
  }

  async close(connectionId: string): Promise<void> {
    try {
      await this.client.send(new DeleteConnectionCommand({ ConnectionId: connectionId }));
    } catch (err) {
      if ((err as { name?: string }).name !== 'GoneException') throw err;
    }
  }
}

type Repo = Pick<EphemeralRepo, 'wsConnections' | 'deleteWsConnection' | 'userWsConnections'>;

/**
 * Live push in AWS: every open browser is a record in the ephemeral table (written by the WebSocket
 * Lambda on connect). Each event goes only to connections whose sites include the device's site,
 * checked at send time like the local hub. Sends run in the background; a Lambda handler awaits
 * `settle()` before it returns so nothing is lost when the Lambda pauses.
 *
 * Unlike the local hub, readings are not batched per second: each Lambda handles one message.
 */
export class ApiGatewayLivePush implements LiveHubLike {
  private pending = new Set<Promise<unknown>>();
  private cache: { until: number; conns: WsConnection[] } | undefined;

  constructor(
    private repo: Repo,
    private sender: WsSender,
    private log: (msg: string) => void = () => undefined,
    private now: () => number = Date.now,
    /** Connection list is re-read at most this often per Lambda instance. */
    private cacheMs = 5_000,
  ) {}

  reading(r: LiveReading): void {
    this.track(this.toSite(r.siteId, r.deviceId, { type: 'readings', items: [{ deviceId: r.deviceId, at: r.receivedAt, values: r.values }] }));
  }

  command(c: CommandDto): void {
    this.track(this.toSite(c.siteId, c.deviceId, { type: 'command', command: c }));
  }

  alert(a: AlertDto): void {
    this.track(this.toSite(a.siteId, a.deviceId, { type: 'alert', alert: a }));
  }

  /** Closes every live connection of a user, after their role or sites change or they are disabled. */
  async closeUser(userId: string): Promise<void> {
    for (const id of await this.repo.userWsConnections(userId)) {
      await this.sender.close(id).catch((err: Error) => this.log(`closing live connection failed: ${err.message}`));
      await this.repo.deleteWsConnection(id);
    }
    this.cache = undefined;
  }

  /** Waits for every send started so far (and any they started). */
  async settle(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  private track(p: Promise<unknown>) {
    const q = p.catch((err: Error) => this.log(`live push failed: ${err.message}`)).finally(() => this.pending.delete(q));
    this.pending.add(q);
  }

  private async connections(): Promise<WsConnection[]> {
    const now = this.now();
    if (this.cache && this.cache.until > now) return this.cache.conns;
    const conns = await this.repo.wsConnections();
    this.cache = { until: now + this.cacheMs, conns };
    return conns;
  }

  private async toSite(siteId: string, deviceId: string, ev: LiveEvent): Promise<void> {
    const conns = (await this.connections()).filter((c) => reaches(c, siteId, deviceId));
    if (!conns.length) return;
    const data = JSON.stringify(ev);
    await Promise.all(conns.map(async (c) => {
      const r = await this.sender.post(c.connectionId, data).catch((err: Error) => { this.log(`live push to a browser failed: ${err.message}`); return 'error' as const; });
      if (r === 'gone') {
        await this.repo.deleteWsConnection(c.connectionId);
        if (this.cache) this.cache.conns = this.cache.conns.filter((x) => x.connectionId !== c.connectionId);
      }
    }));
  }
}
