/** Writes the console's starter code for every device type, on WiFi and on LTE, for check.sh to compile. */
import { mkdirSync, writeFileSync } from 'node:fs';
import { rootCertificates } from 'node:tls';
import { DEVICE_TYPES, starterCode } from '../../packages/shared/src/index.ts';

const out = process.argv[2]!;
for (const network of ['WiFi', 'LTE'] as const) for (const typeKey of Object.keys(DEVICE_TYPES)) {
  const name = `${typeKey}-${network.toLowerCase()}`;
  mkdirSync(`${out}/${name}`, { recursive: true });
  writeFileSync(`${out}/${name}/${name}.ino`, starterCode(
    { name: `TEST-${typeKey}`, slug: `test-${typeKey.replaceAll('_', '-')}`, typeKey, network, intervalSec: 30 },
    { mqttHost: 'mqtt.example.test', mqttPort: 8883, commandTopic: 'devices/{slug}/command', statusTopic: 'devices/{slug}/status', telemetryTopic: 'devices/{slug}/telemetry', rootCertificates: rootCertificates.slice(0, 2).join('\n') },
  ));
}
