/**
 * The logic of the AWS Lambda handlers, separated from the AWS wiring so tests can run it against the
 * local database. Entry points: api.ts, ws.ts, ingest.ts, scheduled.ts in this folder.
 */
import { commandOutcome, updateOutcome, evaluateReading, sweepOffline, type AlertDeps } from '../domain/alerts.ts';
import { liveDeviceIds } from '../domain/fleet.ts';
import { redeemWsTicket } from '../domain/auth.ts';
import { evaluateRules, runAutomationTick, type AutomationDeps } from '../domain/automation.ts';
import { sweepCommands, type CommandDeps } from '../domain/commands.ts';
import { ingestTelemetry, type IngestHealth } from '../domain/ingest.ts';
import { expireApprovals } from '../domain/approvals.ts';
import { deviceStatus, runUpdates, type UpdateDeps } from '../domain/updates.ts';
import { runRetention } from '../domain/retention.ts';
import { runRollup } from '../domain/rollup.ts';
import { topicMatches } from '../mqtt/topic.ts';
import type { Config } from '../config.ts';
import type { CommandPublisher } from '../mqtt/publisher.ts';
import type { Channel } from '../notify/notifier.ts';
import type { PushChannel } from '../notify/push.ts';
import type { Stores } from '../store/index.ts';
import type { ApiGatewayLivePush, WsSender } from './live-push.ts';

export interface HandlerDeps {
  config: Config;
  stores: Stores;
  push: Pick<ApiGatewayLivePush, 'reading' | 'command' | 'alert' | 'settle'>;
  publisher: CommandPublisher;
  email: Channel;
  webPush?: PushChannel;
  health?: IngestHealth;
  clock: () => Date;
  log: (msg: string) => void;
}

const commandDeps = (d: HandlerDeps): CommandDeps => ({ stores: d.stores, clock: d.clock, publisher: d.publisher, live: d.push, config: d.config, log: d.log, onOutcome: (c, ok) => commandOutcome(alertDeps(d), c, ok) });
const alertDeps = (d: HandlerDeps): AlertDeps => ({ stores: d.stores, clock: d.clock, live: d.push, email: d.email, ...(d.webPush ? { push: d.webPush } : {}), config: d.config, log: d.log });
const updateDeps = (d: HandlerDeps): UpdateDeps => ({ ...commandDeps(d), config: d.config, onUpdateOutcome: (x, version, ok) => updateOutcome(alertDeps(d), x, version, ok) });
const automationDeps = (d: HandlerDeps): AutomationDeps => ({ ...commandDeps(d), ...alertDeps(d), config: d.config });

// ---------------------------------------------------------------- IoT rule → ingest

/**
 * What the IoT rules send (see infra): the raw payload base64-encoded, so plain-text and broken
 * messages reach the same parser as locally, plus the topic and IoT Core's receive time.
 * SELECT encode(*, 'base64') AS body, topic() AS topic, timestamp() AS receivedAt FROM '…'
 */
export interface IotRuleEvent {
  body: string;
  topic: string;
  receivedAt: number;
}

export async function handleIotMessage(d: HandlerDeps, ev: IotRuleEvent): Promise<string> {
  if (!ev || typeof ev.topic !== 'string' || ev.topic.length > 256 || typeof ev.body !== 'string' || ev.body.length > 180_000) {
    d.log('IoT rule event has an unexpected shape; ignored');
    return 'ignored';
  }
  const payload = Buffer.from(ev.body, 'base64');
  const receivedAt = Number.isFinite(ev.receivedAt) ? new Date(ev.receivedAt) : d.clock();
  try {
    if (topicMatches(d.config.commands.statusFilter, ev.topic)) {
      return await deviceStatus(updateDeps(d), ev.topic, payload);
    }
    const a = alertDeps(d);
    const out = await ingestTelemetry({
      stores: d.stores, live: d.push, clock: d.clock, ...(d.health ? { health: d.health } : {}),
      onReading: async (device, values, at) => {
        await evaluateReading(a, device, values, at);
        await evaluateRules(automationDeps(d), device, values, at);
      },
    }, { topic: ev.topic, payload, receivedAt });
    return 'result' in out ? out.result : 'rejected';
  } finally {
    await d.push.settle();
  }
}

// ---------------------------------------------------------------- EventBridge → scheduled jobs

/**
 * EventBridge runs this once a minute. Command timeouts must be found within about a second, so the
 * invocation stays for `windowMs` and checks every second; offline alerts every 30 seconds; the
 * hourly roll-up once. Cost: about one Lambda-minute per minute at 256 MB (see docs/COSTS.md).
 */
export async function runScheduledWindow(d: HandlerDeps, opts: { windowMs: number; sleep?: (ms: number) => Promise<void> }): Promise<{ commandChecks: number; offlineChecks: number }> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = d.clock().getTime();
  const safe = async (name: string, fn: () => Promise<unknown>) => {
    try { await fn(); } catch (err) { d.log(`${name} failed: ${(err as Error).message}`); }
  };
  await safe('rollup', () => runRollup(d.stores, d.clock()));
  await safe('approvals', () => expireApprovals(alertDeps(d)));
  await safe('data keeping', () => runRetention(d));
  let commandChecks = 0;
  let offlineChecks = 0;
  let lastOffline = -Infinity;
  while (d.clock().getTime() - start < opts.windowMs) {
    await safe('command timeouts', () => sweepCommands(commandDeps(d)));
    if (commandChecks % 3 === 0) await safe('firmware updates', () => runUpdates(updateDeps(d)));
    commandChecks++;
    if (d.clock().getTime() - lastOffline >= 30_000) {
      lastOffline = d.clock().getTime();
      await safe('offline alerts', () => sweepOffline(alertDeps(d)));
      await safe('schedules', () => runAutomationTick(automationDeps(d)));
      offlineChecks++;
    }
    await d.push.settle();
    await sleep(1000);
  }
  return { commandChecks, offlineChecks };
}

// ---------------------------------------------------------------- API Gateway WebSocket

export interface WsEvent {
  requestContext: { routeKey: string; connectionId: string };
  queryStringParameters?: Record<string, string | undefined> | null;
  headers?: Record<string, string | undefined> | null;
  body?: string | null;
}

/**
 * $connect: the browser must come from the console's own address and bring a fresh single-use ticket
 * from POST /api/ws-ticket. The user's allowed sites are stored with the connection and checked on
 * every send. $disconnect removes it. Messages: "ping" → pong, "hello" → server time.
 */
export async function handleWsEvent(d: Pick<HandlerDeps, 'config' | 'stores' | 'clock' | 'log'>, sender: Pick<WsSender, 'post'>, ev: WsEvent): Promise<{ statusCode: number }> {
  const { routeKey, connectionId } = ev.requestContext;
  if (routeKey === '$connect') {
    const origin = ev.headers?.origin ?? ev.headers?.Origin;
    if (!origin || !d.config.allowedOrigins.includes(origin)) return { statusCode: 403 };
    const user = await redeemWsTicket(d, ev.queryStringParameters?.ticket ?? undefined);
    if (!user) return { statusCode: 401 };
    const deviceIds = await liveDeviceIds(d.stores, user);
    await d.stores.ephemeral.putWsConnection({ connectionId, userId: user.id, siteIds: user.siteIds, ...(deviceIds ? { deviceIds } : {}), connectedAt: d.clock().toISOString() });
    return { statusCode: 200 };
  }
  if (routeKey === '$disconnect') {
    await d.stores.ephemeral.deleteWsConnection(connectionId);
    return { statusCode: 200 };
  }
  const m = (ev.body ?? '').slice(0, 20);
  if (m === 'ping') await sender.post(connectionId, '{"type":"pong"}');
  else if (m === 'hello') await sender.post(connectionId, JSON.stringify({ type: 'hello', serverTime: d.clock().toISOString() }));
  return { statusCode: 200 };
}
