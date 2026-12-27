import mqtt, { type MqttClient } from 'mqtt';
import type { CommandAction } from '@kgp/shared';

/** The console's own sign-in to the broker. None on a laptop. */
export interface BrokerLogin { username?: string; password?: string }

/** Set when the device got the command but its software can never confirm it: the reason. */
export interface PublishResult { unconfirmed: string }

/**
 * Sends a command to a device, through the broker. The browser never talks to the broker.
 *
 * Rules for every implementation:
 * - never retained, so a device that reconnects later does not pick up an old command;
 * - QoS 0, so the broker does not hold the message for a device that is disconnected.
 */
export interface CommandPublisher {
  publish(topic: string, payload: string): Promise<PublishResult | void>;
  /** Why this one device's own software cannot do something, or undefined. */
  cannot?(slug: string, action: CommandAction): string | undefined;
  /** Whether the broker connection is up. Missing where AWS manages it. */
  connected?(): boolean;
  /** Set when this server has no way to reach devices at all: the reason, shown instead of trying. */
  readonly unavailable?: string | undefined;
}

/** A server without a message broker. It never pretends: every command and update is refused with the reason. */
export class NoBroker implements CommandPublisher {
  readonly unavailable = 'The message broker is not connected yet, so nothing can be sent to devices.';
  async publish(): Promise<void> { throw new Error('no message broker is connected'); }
  connected(): boolean { return false; }
}

export class MqttCommandPublisher implements CommandPublisher {
  private constructor(private client: MqttClient) {}

  static async connect(url: string, login: BrokerLogin = {}): Promise<MqttCommandPublisher> {
    const client = await mqtt.connectAsync(url, { clientId: `kgp-console-commands-${process.pid}-${Math.random().toString(36).slice(2, 6)}`, reconnectPeriod: 2000, clean: true, ...login });
    return new MqttCommandPublisher(client);
  }

  async publish(topic: string, payload: string): Promise<void> {
    if (!this.client.connected) throw new Error('Not connected to the message broker');
    await this.client.publishAsync(topic, payload, { qos: 0, retain: false });
  }

  connected(): boolean { return this.client.connected; }

  async close(): Promise<void> {
    await this.client.endAsync();
  }
}
