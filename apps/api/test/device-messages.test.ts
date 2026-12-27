/** Scope 11.4: messages a device sends about itself are kept for the time chosen in Settings. */
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { deviceStatus } from '../src/domain/updates.ts';
import { seedBasic, signedIn, startHarness, type Harness } from './harness.ts';

let h: Harness;
beforeAll(async () => { h = await startHarness({ bridge: false }); await seedBasic(h.stores); }, 60_000);
afterAll(async () => { await h?.stop(); });

it('keeps them as long as Settings says, shows them on the device, and only to people who may see it', async () => {
  await h.stores.settings.put({ ...(await h.stores.settings.get()), retention: { readingsDays: 90, summariesMonths: 36, alertsMonths: 24, messagesMonths: 3 } });
  const body = JSON.stringify({ note: '<b>rebooted</b>' });
  await deviceStatus(h.updateDeps, 'devices/borewell-motor-01/status', body);
  await deviceStatus(h.updateDeps, 'devices/nobody-knows-me/status', body);
  const [ok, other] = [await signedIn(h, 'Viewer', ['site_a']), await signedIn(h, 'Viewer', ['site_b'])];
  expect((await ok.client.req('GET', '/api/devices/dev_motor/messages')).json).toMatchObject({ messages: [{ body }] });
  expect((await ok.client.req('GET', '/api/devices/dev_tank/messages')).json).toEqual({ messages: [] });
  expect((await other.client.req('GET', '/api/devices/dev_motor/messages')).status).toBe(404);
  const r = await h.stores.db.doc.send(new QueryCommand({ TableName: h.stores.db.t.ephemeral, KeyConditionExpression: 'PK = :p', ExpressionAttributeValues: { ':p': 'DEVMSG#dev_motor' } }));
  const days = ((r.Items![0]!.ttl as number) - h.clock.now.getTime() / 1000) / 86400;
  expect(days).toBeGreaterThan(90);
  expect(days).toBeLessThan(93);
});
