import mqtt, { type MqttClient } from 'mqtt';
import { ingestTelemetry, type IngestDeps } from '../domain/ingest.ts';
import { topicMatches } from './topic.ts';

/** Another topic to listen to, for example device replies on devices/+/status. */
export interface ExtraSubscription {
  filter: string;
  handle(topic: string, payload: Buffer): Promise<unknown>;
}

/**
 * Local stand-in for the AWS IoT Rules: subscribes to telemetry (and device replies) on the local
 * broker and hands each message to the same functions the Lambdas use. Never runs in production.
 */
export function startLocalBridge(url: string, filter: string, deps: IngestDeps, log: (msg: string) => void, extra: ExtraSubscription[] = []): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const client = mqtt.connect(url, { clientId: `kgp-console-bridge-${process.pid}-${Math.random().toString(36).slice(2, 6)}`, reconnectPeriod: 2000, clean: true });
    let first = true;
    const filters = [filter, ...extra.map((e) => e.filter)];
    client.on('connect', () => {
      client.subscribe(filters, { qos: 0 }, (err) => {
        if (err) return reject(err);
        log(`MQTT bridge subscribed to ${filters.join(', ')} on ${url}`);
        if (first) { first = false; resolve(client); }
      });
    });
    client.on('error', (err) => { log(`MQTT bridge error: ${err.message}`); if (first) reject(err); });
    // Messages are handled one at a time per arrival; errors are logged, never crash the process.
    client.on('message', (topic, payload) => {
      const match = extra.find((e) => topicMatches(e.filter, topic));
      const work = match ? match.handle(topic, payload) : ingestTelemetry(deps, { topic, payload, receivedAt: new Date() });
      work.catch((err: Error) => log(`handling ${topic} failed: ${err.message}`));
    });
  });
}

export { topicMatches } from './topic.ts';
