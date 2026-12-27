import mqtt, { type MqttClient } from 'mqtt';

/**
 * Sends a command to a device. Locally: the local broker. In AWS (Phase 7): the IoT Data Plane
 * `Publish` call from the API's Lambda; the browser never talks to IoT Core.
 *
 * Rules for every implementation:
 * - never retained, so a device that reconnects later does not pick up an old command;
 * - QoS 0, so the broker does not hold the message for a device that is disconnected.
 */
export interface CommandPublisher {
  publish(topic: string, payload: string): Promise<void>;
  /** Whether the broker connection is up. Missing where AWS manages it. */
  connected?(): boolean;
}

export class MqttCommandPublisher implements CommandPublisher {
  private constructor(private client: MqttClient) {}

  static async connect(url: string): Promise<MqttCommandPublisher> {
    const client = await mqtt.connectAsync(url, { clientId: `kgp-console-commands-${process.pid}-${Math.random().toString(36).slice(2, 6)}`, reconnectPeriod: 2000, clean: true });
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
