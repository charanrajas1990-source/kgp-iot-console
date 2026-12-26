import type { AlertDto, CommandDto, LiveEvent } from '@kgp/shared';

/** One reading that arrived, as sent to browsers. */
export interface LiveReading {
  deviceId: string;
  siteId: string;
  at: string;
  receivedAt: string;
  values: Record<string, number | string>;
}

/**
 * How ingest tells browsers that a real message arrived.
 * Local: the in-process WebSocket hub. AWS: API Gateway Management API (Phase 7).
 */
export interface LivePush {
  reading(r: LiveReading): void;
  /** Command status changes and alerts are sent at once (not batched), only to the device's site. */
  command?(c: CommandDto): void;
  alert?(a: AlertDto): void;
}

/** What the HTTP routes need: push, plus closing a user's live connections after a role or site change. */
export interface LiveHubLike extends LivePush {
  closeUser(userId: string): void | Promise<void>;
  /** Present only where the API itself serves WebSockets (local). */
  add?(c: LiveConnection): () => void;
}

/** Whether a live connection may receive a message about this device. Checked for every message. */
export function reaches(c: { siteIds: string[] | '*'; deviceIds?: string[] }, siteId: string, deviceId: string): boolean {
  if (c.deviceIds) return c.deviceIds.includes(deviceId);
  return c.siteIds === '*' || c.siteIds.includes(siteId);
}

export interface LiveConnection {
  userId?: string;
  /** Sites this connection may receive; '*' for all. Checked for every message. */
  siteIds: string[] | '*';
  /** When set, only these devices: for users who reach single devices or a vendor company's devices. */
  deviceIds?: string[];
  send(event: LiveEvent): void;
  close?(): void;
}

/**
 * In-process hub with per-connection batching: readings are queued and flushed at most once per
 * `flushMs`, keeping only the newest values per device. Keeps 500 devices smooth in the browser.
 */
export class LiveHub implements LiveHubLike {
  private conns = new Map<LiveConnection, Map<string, LiveReading>>();
  private timer: NodeJS.Timeout | undefined;

  constructor(private flushMs = 1000) {}

  add(c: LiveConnection): () => void {
    this.conns.set(c, new Map());
    this.ensureTimer();
    return () => {
      this.conns.delete(c);
      if (this.conns.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
  }

  /** Closes every live connection of a user, for example after their role or sites change. */
  closeUser(userId: string): void {
    for (const c of [...this.conns.keys()]) {
      if (c.userId !== userId) continue;
      this.conns.delete(c);
      try { c.close?.(); } catch { /* already closed */ }
    }
  }

  get size(): number {
    return this.conns.size;
  }

  reading(r: LiveReading): void {
    for (const [c, queue] of this.conns) {
      if (!reaches(c, r.siteId, r.deviceId)) continue;
      const prev = queue.get(r.deviceId);
      queue.set(r.deviceId, prev && prev.at > r.at ? { ...r, values: { ...r.values, ...prev.values }, at: prev.at } : { ...r, values: { ...(prev?.values ?? {}), ...r.values } });
    }
  }

  command(c: CommandDto): void {
    this.toSite(c.siteId, c.deviceId, { type: 'command', command: c });
  }

  alert(a: AlertDto): void {
    this.toSite(a.siteId, a.deviceId, { type: 'alert', alert: a });
  }

  private toSite(siteId: string, deviceId: string, ev: LiveEvent) {
    for (const c of this.conns.keys()) {
      if (!reaches(c, siteId, deviceId)) continue;
      try { c.send(ev); } catch { /* removed by its close handler */ }
    }
  }

  flush(): void {
    for (const [c, queue] of this.conns) {
      if (queue.size === 0) continue;
      const items = [...queue.values()].map((r) => ({ deviceId: r.deviceId, at: r.receivedAt, values: r.values }));
      queue.clear();
      try {
        c.send({ type: 'readings', items });
      } catch {
        // A broken socket is removed by its close handler.
      }
    }
  }

  private ensureTimer() {
    if (!this.timer) {
      this.timer = setInterval(() => this.flush(), this.flushMs);
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.conns.clear();
  }
}
