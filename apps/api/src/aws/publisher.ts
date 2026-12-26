import { IoTDataPlaneClient, PublishCommand } from '@aws-sdk/client-iot-data-plane';
import type { CommandPublisher } from '../mqtt/publisher.ts';

/**
 * Commands in AWS: the IoT Data Plane `Publish` call, from the API Lambda only.
 * QoS 0 and retain false, always: IoT Core then never stores a command for a device that is offline,
 * and a device that reconnects later never receives an old ON or OFF.
 * The Lambda's role may publish only to the two command topic patterns (see infra).
 */
export class IotDataCommandPublisher implements CommandPublisher {
  constructor(private client: Pick<IoTDataPlaneClient, 'send'>) {}

  static create(endpoint: string, region: string): IotDataCommandPublisher {
    if (!/^https:\/\/[a-z0-9-]+\.iot\.[a-z0-9-]+\.amazonaws\.com$/.test(endpoint)) {
      throw new Error('IOT_DATA_ENDPOINT must look like https://xxxx-ats.iot.<region>.amazonaws.com');
    }
    return new IotDataCommandPublisher(new IoTDataPlaneClient({ endpoint, region }));
  }

  async publish(topic: string, payload: string): Promise<void> {
    await this.client.send(new PublishCommand({ topic, payload: Buffer.from(payload), qos: 0, retain: false }));
  }
}
