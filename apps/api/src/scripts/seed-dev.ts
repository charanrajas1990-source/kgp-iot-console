/**
 * Development seed: the 5 sites and 34 sample devices from the client's reference HTML.
 * Every device is marked `simulated: true` and shows a "Simulated" label. Refuses to run in production.
 */
import { loadConfig } from '../config.ts';
import { createStores } from '../store/index.ts';
import { ensureTables } from '../store/tables.ts';
import { SlugTakenError } from '../store/devices.ts';
import { SAMPLE_DEVICES, SAMPLE_SITES } from '@kgp/shared/sample-fleet';
import { getType } from '@kgp/shared';

/**
 * Development data only: the client's real firmware is legacy (plain ON/OFF, no reply). So the
 * console's confirmed path can be seen locally, the first controllable device of each type
 * speaks the JSON format with replies and allows remote reboot. The simulator answers both.
 */
const seen = new Set<string>();
const jsonDemo = new Set(SAMPLE_DEVICES.filter((d) => {
  if (!getType(d.typeKey)?.controllable || seen.has(d.typeKey)) return false;
  seen.add(d.typeKey);
  return true;
}).map((d) => d.slug));
const modeFor = (slug: string) => (jsonDemo.has(slug)
  ? { commandMode: 'json' as const, capabilities: { reboot: true, ota: false } }
  : { commandMode: 'legacy' as const, capabilities: { reboot: false, ota: false } });

const config = loadConfig();
if (config.production || !config.simulatorEnabled) {
  console.error('Seeding simulated devices is only allowed in development (APP_ENV=local, SIMULATOR_ENABLED=true).');
  process.exit(1);
}
const stores = createStores(config);
await ensureTables(stores.db);
const now = new Date().toISOString();
for (const s of SAMPLE_SITES) await stores.sites.put({ ...s, createdAt: now });
let added = 0;
let updated = 0;
for (const d of SAMPLE_DEVICES) {
  try {
    await stores.devices.create({ ...d, expectedIntervalSec: config.defaultIntervalSec, ...modeFor(d.slug), simulated: true, createdAt: now });
    added++;
  } catch (err) {
    if (!(err instanceof SlugTakenError)) throw err;
    // Older seeds made every device legacy. Move the demo devices over, but only if nobody edited them.
    const prev = (await stores.devices.get(d.id))?.device;
    if (prev && prev.simulated && jsonDemo.has(d.slug) && prev.commandMode === 'legacy' && !prev.capabilities.reboot) {
      await stores.devices.update(prev, { ...prev, ...modeFor(d.slug) });
      updated++;
    }
  }
}
if (updated) console.log(`Switched ${updated} simulated devices to the JSON command format (development only).`);
console.log(`Seeded ${SAMPLE_SITES.length} sites and ${added} new simulated devices (${SAMPLE_DEVICES.length - added} already existed).`);
