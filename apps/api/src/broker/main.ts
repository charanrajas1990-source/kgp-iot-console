/** The broker as its own process, so a new version of the console does not disconnect the devices. */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { deviceSecrets } from '../store/device-secrets.ts';
import { createDb, LIVE_TABLE_PREFIX } from '../store/db.ts';
import { startBroker } from './broker.ts';

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`${k} is not set.`); process.exit(1); } return v; };
const log = (m: string) => console.log(`${new Date().toISOString()} broker: ${m.replace(/[\r\n]+/g, ' ')}`);
const [certFile, keyFile] = [need('BROKER_CERT_FILE'), need('BROKER_KEY_FILE')];
const serverPassword = need('BROKER_SERVER_PASSWORD');
if (serverPassword.length < 32) { console.error('BROKER_SERVER_PASSWORD must have at least 32 characters.'); process.exit(1); }
const db = createDb({ region: 'ap-south-1', ddbEndpoint: undefined, tablePrefix: LIVE_TABLE_PREFIX, postgres: { url: need('DATABASE_URL'), caFile: process.env.DATABASE_CA_FILE, max: 5 } });

// On a new server the certificate comes a minute after the start.
for (let i = 0; !(existsSync(certFile) && existsSync(keyFile)); i++) { if (i % 12 === 0) log('waiting for the certificate'); await sleep(5000); }
const read = () => ({ cert: readFileSync(certFile, 'utf8'), key: readFileSync(keyFile, 'utf8') });
const broker = await startBroker({
  lookup: (slug) => deviceSecrets(db).hashOf(slug), serverPassword, tls: read(), log,
  tlsPort: Number(process.env.BROKER_TLS_PORT ?? 8883), plainPort: Number(process.env.BROKER_PLAIN_PORT ?? 1883),
  ...(process.env.BROKER_OPEN_PORT ? { openPort: Number(process.env.BROKER_OPEN_PORT) } : {}),
});
log(`ready: devices on ${broker.tlsPort} (encrypted)${broker.openPort ? ` and ${broker.openPort} (not encrypted)` : ''}, the console on 127.0.0.1:${broker.plainPort}`);

// The certificate is renewed about every 60 days; connected devices do not notice.
let seen = statSync(certFile).mtimeMs;
setInterval(() => {
  try {
    const at = statSync(certFile).mtimeMs;
    if (at === seen) return;
    broker.setCertificate(read());
    seen = at;
    log('new certificate in use');
  } catch (err) { log(`certificate not read: ${(err as Error).message}`); }
}, 60_000).unref();
setInterval(() => log(`${broker.devices()} devices connected`), 900_000).unref();
for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => { void Promise.race([broker.close(), sleep(5000)]).then(() => process.exit(0)); });
