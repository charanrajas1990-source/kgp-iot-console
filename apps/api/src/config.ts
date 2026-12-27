import { z } from 'zod';
import { SERVER_USER } from './mqtt/topic.ts';

const bool = z
  .string()
  .optional()
  .transform((v) => v === 'true' || v === '1');

const EnvSchema = z.object({
  /**
   * local/test: a laptop. production: the real console. demo: simulated devices only, an in-memory
   * database, no message broker, no email, no AWS.
   */
  APP_ENV: z.enum(['local', 'test', 'production', 'demo']).default('local'),
  /**
   * Where production runs. server: one always-running server with its own broker, on PostgreSQL (client scope 14).
   * vercel: Vercel Functions on PostgreSQL, without devices. aws: serverless with AWS IoT Core, not in use.
   */
  HOSTING: z.enum(['aws', 'vercel', 'server']).default('aws'),
  PORT: z.coerce.number().int().default(3100),
  WEB_ORIGIN: z.string().url().default('http://localhost:5173'),
  /** More addresses the console may be opened from, comma-separated. Local default: the production preview on 4173. */
  EXTRA_WEB_ORIGINS: z.string().optional(),
  DDB_ENDPOINT: z.string().url().optional(),
  /**
   * PostgreSQL (client scope 11 and 13: Supabase, Mumbai) instead of DynamoDB. Holds a password: only in the
   * environment or a secret store, never in a file under Git.
   */
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must start with postgresql://').optional(),
  /** The database provider's certificate file, when it is not signed by a public authority (Supabase gives one). */
  DATABASE_CA_FILE: z.string().optional(),
  /** How long the raw message log is kept. */
  MESSAGE_LOG_DAYS: z.coerce.number().int().min(1).max(7).default(7),
  DATABASE_POOL: z.coerce.number().int().min(1).max(200).default(20),
  DDB_TABLE_PREFIX: z.string().min(1).default('kgp-console-local-'),
  MQTT_URL: z.string().default('mqtt://localhost:1883'),
  AWS_REGION: z.string().default('ap-south-1'),
  TELEMETRY_TOPIC_FILTER: z.string().default('devices/+/telemetry'),
  DEFAULT_INTERVAL_SEC: z.coerce.number().int().positive().default(15),
  RAW_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  SESSION_IDLE_HOURS: z.coerce.number().positive().default(12),
  SESSION_MAX_DAYS: z.coerce.number().positive().default(7),
  SIMULATOR_ENABLED: bool,
  COMMAND_TIMEOUT_SEC: z.coerce.number().int().min(3).max(120).default(30),
  // Broker the starter code (.ino) connects to. A placeholder until the broker is decided.
  STARTER_MQTT_HOST: z.string().regex(/^[A-Za-z0-9.-]{1,253}$/).default("YOUR-BROKER-HOST"),
  STARTER_MQTT_PORT: z.coerce.number().int().min(1).max(65535).default(8883),
  COMMAND_TOPIC_LEGACY: z.string().default('devices/{slug}/telemetry/command'),
  COMMAND_TOPIC_JSON: z.string().default('devices/{slug}/command'),
  STATUS_TOPIC_FILTER: z.string().default('devices/+/status'),
  /** `off` only on a laptop or in tests: important actions then run without a second person. */
  APPROVALS: z.enum(['on', 'off']).default('on'),
  EMAIL_TRANSPORT: z.enum(['outbox', 'ses', 'off']).optional(),
  EMAIL_FROM: z.string().default('KGP Inovation console <alerts@example.invalid>'),
  SES_REGION: z.string().optional(),
  START_LOCAL_BRIDGE: z.string().optional(),
  /** Production scripts run from a laptop (create-admin, restore test) do not serve HTTP and set this to false. */
  REQUIRE_ORIGIN_VERIFY: z.string().optional(),
  /** Invoice number pattern (open question 23): {fy} = 2026-27, {seq} = running number padded to 4 digits. */
  /** AWS only: the live-update address browsers connect to (API Gateway WebSocket stage URL). */
  PUBLIC_WS_URL: z.string().regex(/^wss:\/\//, 'PUBLIC_WS_URL must start with wss://').optional(),
  /**
   * AWS only: a random value CloudFront adds to every request it forwards (header x-kgp-origin-verify).
   * Requests without it did not come through CloudFront and are refused. Read from Secrets Manager at
   * start-up by src/aws/runtime.ts, never stored in a file.
   */
  ORIGIN_VERIFY: z.string().min(32).optional(),
  /** HOSTING=server: this server's own https address. Devices download updates from it. */
  API_ORIGIN: z.string().regex(/^https:\/\/[a-z0-9.-]+$/, 'API_ORIGIN must be an https address without a path').optional(),
  /** HOSTING=server: what this server signs in to its own broker with. */
  BROKER_SERVER_PASSWORD: z.string().min(32).optional(),
  INVOICE_NUMBER_FORMAT: z.string().regex(/\{seq\}/, 'INVOICE_NUMBER_FORMAT must contain {seq}').default('KGP/{fy}/{seq}'),
});

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const e = EnvSchema.parse(env);
  const production = e.APP_ENV === 'production';
  const demo = e.APP_ENV === 'demo';
  const vercel = production && e.HOSTING === 'vercel';
  const server = production && e.HOSTING === 'server';
  if (demo) {
    // The demo is simulated data by definition, and must never reach a real database or device.
    // Its database is either the in-process emulator or the demo's own AWS tables, never production's.
    if (e.DATABASE_URL) throw new Error('APP_ENV=demo never uses DATABASE_URL: that is the real console.');
    if (e.DDB_ENDPOINT && !/^http:\/\/127\.0\.0\.1:\d+$/.test(e.DDB_ENDPOINT)) throw new Error('APP_ENV=demo uses the in-process database (http://127.0.0.1:<port>) or AWS, nothing else.');
    if (!e.DDB_TABLE_PREFIX.startsWith('kgp-console-demo-')) throw new Error('APP_ENV=demo may only use tables named kgp-console-demo-*.');
    if (e.EMAIL_TRANSPORT && e.EMAIL_TRANSPORT !== 'off') throw new Error('APP_ENV=demo sends no email.');
    if (e.PUBLIC_WS_URL || e.ORIGIN_VERIFY) throw new Error('APP_ENV=demo does not use the AWS settings.');
  }
  if (production && e.SIMULATOR_ENABLED) {
    throw new Error('SIMULATOR_ENABLED=true is not allowed when APP_ENV=production. Simulated data is for development only.');
  }
  if ((production || demo) && e.APPROVALS === 'off') throw new Error('APPROVALS=off is for development only.');
  const emailTransport = e.EMAIL_TRANSPORT ?? (production || demo ? 'off' : 'outbox');
  if (production && emailTransport === 'outbox') {
    throw new Error('EMAIL_TRANSPORT=outbox is for development only. Use ses or off in production.');
  }
  if (vercel) {
    if (!e.DATABASE_URL) throw new Error('HOSTING=vercel needs DATABASE_URL (PostgreSQL).');
    if (!env.WEB_ORIGIN?.startsWith('https://')) throw new Error('HOSTING=vercel needs WEB_ORIGIN, the https address of the console.');
    if (/^kgp-console-(demo|local)-/.test(e.DDB_TABLE_PREFIX)) throw new Error('HOSTING=vercel may not use the demo or local tables.');
    if (e.PUBLIC_WS_URL || e.ORIGIN_VERIFY) throw new Error('HOSTING=vercel does not use the CloudFront and API Gateway settings.');
  }
  if (server) {
    const missing = [!e.DATABASE_URL && 'DATABASE_URL', !env.WEB_ORIGIN?.startsWith('https://') && 'WEB_ORIGIN (https)', !e.API_ORIGIN && 'API_ORIGIN', !e.PUBLIC_WS_URL && 'PUBLIC_WS_URL', !e.ORIGIN_VERIFY && 'ORIGIN_VERIFY', !e.BROKER_SERVER_PASSWORD && 'BROKER_SERVER_PASSWORD'].filter(Boolean);
    if (missing.length) throw new Error(`HOSTING=server needs ${missing.join(', ')}.`);
    if (/^kgp-console-(demo|local)-/.test(e.DDB_TABLE_PREFIX)) throw new Error('HOSTING=server may not use the demo or local tables.');
    if (!/^mqtt:\/\/127\.0\.0\.1:\d+$/.test(e.MQTT_URL)) throw new Error('HOSTING=server talks only to its own broker: MQTT_URL must be mqtt://127.0.0.1:<port>.');
  }
  if (production && !vercel && !e.ORIGIN_VERIFY && e.REQUIRE_ORIGIN_VERIFY !== 'false') {
    throw new Error('ORIGIN_VERIFY is required in production (the API only accepts requests that come through the website).');
  }
  if (production && e.DDB_ENDPOINT) {
    throw new Error('DDB_ENDPOINT must not be set in production.');
  }
  if (e.DATABASE_URL && e.DDB_ENDPOINT) throw new Error('Set DATABASE_URL or DDB_ENDPOINT, not both.');
  return {
    env: e.APP_ENV,
    production,
    demo,
    /** The one always-running server with its own broker. */
    server,
    /** Outside a laptop, passwords must come encrypted and every change needs a one-time number (scope SEC-02, SEC-03). */
    strictRequests: production || demo,
    approvals: e.APPROVALS === 'on',
    /** Demo only: the site's address changes with every Vercel deployment, so a POST from the same host is allowed. */
    allowSameHostOrigin: demo,
    port: e.PORT,
    webOrigin: e.WEB_ORIGIN,
    allowedOrigins: [e.WEB_ORIGIN, ...(e.EXTRA_WEB_ORIGINS ?? (production || demo ? '' : 'http://localhost:4173')).split(',').map((x) => x.trim()).filter(Boolean)],
    ddbEndpoint: e.DDB_ENDPOINT ?? (production || demo ? undefined : 'http://localhost:8000'),
    tablePrefix: e.DDB_TABLE_PREFIX,
    postgres: e.DATABASE_URL ? { url: e.DATABASE_URL, caFile: e.DATABASE_CA_FILE, max: e.DATABASE_POOL } : undefined,
    mqttUrl: e.MQTT_URL,
    ...(server ? { mqttLogin: { username: SERVER_USER, password: e.BROKER_SERVER_PASSWORD! } } : {}),
    /** Where devices download updates: the server itself, else through the website. */
    downloadOrigin: e.API_ORIGIN ?? e.WEB_ORIGIN,
    region: e.AWS_REGION,
    telemetryTopicFilter: e.TELEMETRY_TOPIC_FILTER,
    defaultIntervalSec: e.DEFAULT_INTERVAL_SEC,
    messageLogDays: e.MESSAGE_LOG_DAYS,
    rawRetentionDays: e.RAW_RETENTION_DAYS,
    sessionIdleMs: e.SESSION_IDLE_HOURS * 3600_000,
    sessionMaxMs: e.SESSION_MAX_DAYS * 24 * 3600_000,
    simulatorEnabled: demo || (!production && e.SIMULATOR_ENABLED),
    /** The receiver: on this laptop and on the one server. With AWS IoT Core a rule invokes ingest instead. */
    startLocalBridge: server || (!production && !demo && e.START_LOCAL_BRIDGE !== 'false'),
    invoiceNumberFormat: e.INVOICE_NUMBER_FORMAT,
    publicWsUrl: e.PUBLIC_WS_URL,
    originVerify: e.ORIGIN_VERIFY,
    commands: {
      timeoutSec: e.COMMAND_TIMEOUT_SEC,
      legacyTopic: e.COMMAND_TOPIC_LEGACY,
      jsonTopic: e.COMMAND_TOPIC_JSON,
      statusFilter: e.STATUS_TOPIC_FILTER,
    },
    starter: { mqttHost: e.STARTER_MQTT_HOST, mqttPort: e.STARTER_MQTT_PORT },
    email: {
      transport: emailTransport,
      from: e.EMAIL_FROM,
      /** The sender is still the placeholder until the client gives a domain (OPEN_QUESTIONS.md). */
      placeholderSender: /example\.invalid/i.test(e.EMAIL_FROM),
      sesRegion: e.SES_REGION ?? e.AWS_REGION,
    },
    cookie: production || demo
      ? { name: '__Host-kgp_session', secure: true }
      : { name: 'kgp_session', secure: false },
  };
}

/** Whether devices sign in to a broker of ours, with a password made in the console. */
export const ownBroker = (c: Pick<Config, 'server' | 'production' | 'demo'>) => c.server || (!c.production && !c.demo);
