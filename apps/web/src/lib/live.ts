import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AlertDto, CommandDto, LiveEvent } from '@kgp/shared';
import { api } from './api.ts';

export type LiveStatus = 'connecting' | 'open' | 'lost';

export interface LiveEntry {
  values: Record<string, number | string>;
  lastSeenAt: string;
  /** Browser time when a real message last arrived (drives the pulse). */
  arrivedAt: number;
}

/**
 * Live readings from the WebSocket. Only real messages reach here, so a pulse always means a
 * message arrived. Updates are batched by the server (one per second at most).
 */
class LiveStore {
  entries = new Map<string, LiveEntry>();
  /** Latest known state of each command, by command id. Only the server sends these. */
  commands = new Map<string, CommandDto>();
  /** Goes up whenever an alert starts, ends or is acknowledged, so alert lists reload. */
  alertTick = 0;
  lastAlert: AlertDto | undefined;
  status: LiveStatus = 'connecting';
  offsetMs = 0;
  private version = 0;
  private listeners = new Set<() => void>();
  private ws: WebSocket | undefined;
  private retry = 0;
  private stopped = true;
  private timer: number | undefined;

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  private emit() { this.version++; this.listeners.forEach((l) => l()); }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  stop() {
    this.stopped = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
    this.ws = undefined;
    this.pollCursor = undefined;
    this.entries.clear();
    this.commands.clear();
    this.lastAlert = undefined;
    this.status = 'connecting';
    this.emit();
  }

  private waitingForNetwork = false;

  private async connect() {
    if (this.stopped) return;
    this.status = this.retry === 0 ? 'connecting' : 'lost';
    this.emit();
    // The phone has no network: try again only when it does, instead of retrying on a timer.
    if (!navigator.onLine) {
      if (!this.waitingForNetwork) {
        this.waitingForNetwork = true;
        window.addEventListener('online', () => { this.waitingForNetwork = false; this.retry = 0; void this.connect(); }, { once: true });
      }
      return;
    }
    let ticket: string;
    let url: string | undefined;
    let poll: boolean | undefined;
    try {
      ({ ticket, url, poll } = await api<{ ticket: string; url?: string; poll?: boolean }>('POST', '/ws-ticket'));
    } catch {
      return this.scheduleReconnect();
    }
    if (poll) return this.pollLoop();
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // In AWS the server names the live-update address (API Gateway WebSocket); locally it is /api/ws.
    const base = url ?? `${proto}//${location.host}/api/ws`;
    const ws = new WebSocket(`${base}?ticket=${encodeURIComponent(ticket)}`);
    this.ws = ws;
    // Ask for the server time: API Gateway cannot send a message while the connection is opening.
    ws.onopen = () => { try { ws.send('hello'); } catch { /* closing */ } };
    ws.onmessage = (m) => {
      let ev: LiveEvent;
      try { ev = JSON.parse(m.data as string) as LiveEvent; } catch { return; }
      this.handle(ev);
    };
    ws.onclose = () => { if (this.ws === ws) this.scheduleReconnect(); };
  }

  private pollCursor: string | undefined;

  /**
   * Demo only (Vercel cannot keep a WebSocket open): asks the server for new events every 3 seconds.
   * Only events the server sends are shown, exactly as with the WebSocket.
   */
  private async pollLoop() {
    while (!this.stopped) {
      try {
        const r = await api<{ cursor: string; serverTime: string; events: LiveEvent[] }>('POST', '/live/poll', this.pollCursor ? { cursor: this.pollCursor } : {});
        if (this.stopped) return;
        this.pollCursor = r.cursor;
        this.handle({ type: 'hello', serverTime: r.serverTime });
        for (const ev of r.events) this.handle(ev);
      } catch {
        this.pollCursor = undefined;
        return this.scheduleReconnect();
      }
      await new Promise((ok) => { this.timer = window.setTimeout(ok, 3000); });
    }
  }

  private handle(ev: LiveEvent) {
    if (ev.type === 'hello') {
      this.offsetMs = Date.parse(ev.serverTime) - Date.now();
      this.status = 'open';
      this.retry = 0;
      this.emit();
    } else if (ev.type === 'readings') {
      const now = Date.now();
      for (const it of ev.items) {
        const prev = this.entries.get(it.deviceId);
        // The same message again (the demo's polling can repeat one) is not a new arrival: no pulse.
        if (prev && prev.lastSeenAt === it.at) continue;
        this.entries.set(it.deviceId, { values: { ...(prev?.values ?? {}), ...it.values }, lastSeenAt: it.at, arrivedAt: now });
      }
      this.emit();
    } else if (ev.type === 'command') {
      this.commands.set(ev.command.id, ev.command);
      this.emit();
    } else if (ev.type === 'alert') {
      this.lastAlert = ev.alert;
      this.alertTick++;
      this.emit();
    }
  }

  private scheduleReconnect() {
    if (this.stopped) return;
    this.status = 'lost';
    this.emit();
    const delay = [1000, 2000, 5000, 10000, 20000][Math.min(this.retry++, 4)]!;
    this.timer = window.setTimeout(() => void this.connect(), delay);
  }
}

export const live = new LiveStore();

export function useLive() {
  useSyncExternalStore(live.subscribe, live.getVersion);
  return live;
}

/** Server-corrected current time, ticking every `ms`. Used to keep "last seen" and online state current. */
export function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date(Date.now() + live.offsetMs));
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date(Date.now() + live.offsetMs)), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}

export function useBrowserOnline(): boolean {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOn(true);
    const b = () => setOn(false);
    window.addEventListener('online', a);
    window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}
