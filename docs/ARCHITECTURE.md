# Architecture note

## Shape

```
                    AWS (Phase 7)                                   Laptop (Phases 1-6)
Device --MQTT/TLS--> IoT Core --rule kgp_console_ingest--> ingest    Simulator --MQTT--> Mosquitto
                       ^                                    Lambda                          |
                       |                                      |                        local bridge
                       |                                      v                     (same ingest code)
                       |                          DynamoDB (kgp-console-*)                  |
                       |                                      |                     DynamoDB Local
                       |                          WebSocket push (API GW WS)                |
                       |                                      v                     ws server in API
Browser (PWA) --HTTPS--> CloudFront --/api--> API GW HTTP --> api Lambda (Fastify) --> same code
                                   --/ws --> API GW WebSocket
api Lambda --IoT Data Plane Publish (QoS 0)--> IoT Core --> device --> devices/{slug}/status --> rule kgp_console_status --> ingest
```

The browser only talks to `/api` and `/ws` on our own domain. It never sees AWS keys or IoT Core.

## Repo

```
apps/web          React + Vite + vite-plugin-pwa + Chart.js
apps/api          Fastify app; runs as a local server and as a Lambda (@fastify/aws-lambda)
apps/api/src/lambdas  ingest, status-reply, ws-connect/disconnect, scheduled (offline sweep, rollups, command timeouts)
packages/shared   device-type registry, Zod schemas, money/time helpers, role table, message adapter
infra             AWS CDK app (nothing deployed without approval; `cdk diff` shown first)
tools/simulator   29-type simulator: normal, offline, bad message, alert values, reply, ignore
tools/scripts     create-admin, seed-dev, restore-test
```

pnpm workspaces. Node 24 LTS (Lambda `nodejs24.x`), confirmed against Lambda's runtime list when infra
is written; Node 22 is the fallback. TypeScript strict everywhere.

## Ports and adapters (same logic local and on Lambda)

| Interface | Local | AWS |
|---|---|---|
| `Store` (repositories per entity) | DynamoDB Local in Docker | DynamoDB |
| `CommandPublisher` | Mosquitto via mqtt.js | IoT Data Plane `Publish`, QoS 0, retain false |
| `LivePush` | in-process WebSocket server | API Gateway Management API `PostToConnection` |
| `Scheduler` | `setInterval` in the API process | EventBridge Scheduler, rate 1 minute |
| `Mailer` | writes to `./.mail/*.eml` + console | SES |
| `Notifier` (email / later WhatsApp, SMS) | email only | email only |
| `FileStore` (firmware, invoice PDFs) | `./.files` | private S3, presigned URLs |
| `Clock` | real or fake (tests) | real |

Business logic (ingest, online rule, alerts, billing, permissions, commands) lives in plain functions in
`apps/api/src/domain` and takes these interfaces as arguments. Handlers are thin.

## Ingest path

1. The IoT rule `SELECT *, topic() AS topic, timestamp() AS receivedAt FROM 'devices/+/telemetry'`
   invokes the ingest Lambda. Locally, a bridge subscribes to Mosquitto with the same filter.
2. `parseMessage(topic, body)` in `packages/shared/src/adapter.ts` is the only format-aware code.
   It returns `{slug, deviceTime?, values, unknownFields}` or a rejection reason.
3. Slug from topic -> device lookup. Unknown slug -> upsert into Discovered devices; stop.
4. Validate values against the type. Bad fields go to the message log with reason; good ones are kept.
5. De-duplicate on `(deviceId, deviceTime or hash of body)`; out-of-order readings are stored in
   history but do not overwrite the latest state if older than it.
6. Write telemetry row, update latest state (conditional on newer time), bump hourly summary.
7. Evaluate alert rules (with delay and cooldown state on the alert-rule-state item).
8. Push a compact update to subscribed browser connections, batched every 1 s per connection.

Online = `now - lastSeenAt <= 3 x expectedIntervalSec` (default 15 s). Computed when read, so the
screen is always right. A 1-minute sweep raises and clears offline alerts. If the client allows,
IoT Core lifecycle events (`$aws/events/presence/...`) can add instant disconnect detection later.

## Command path

1. `POST /api/devices/:id/commands` with action, password, reason.
2. Server checks: session, role, site access, password (re-hash check, rate-limited), device type is
   controllable, device online now, no pending command, safety rule (GPS speed 0 in a reading less than
   30 s old), Auto disabled in legacy mode.
3. Save command `Sending` -> publish -> `Waiting for device` (JSON mode) or `Sent, not confirmed` (legacy).
4. Reply on `devices/{slug}/status` with `commandId` -> `Confirmed` or `Failed` (device says so).
5. A timer marks `No reply` after 10 s (configurable). Late replies are recorded but do not flip the
   status back to Confirmed silently; they show as "Device replied late at …".
6. Publish with **QoS 0 and retain false**. QoS 1 to a device with a persistent session would make IoT
   Core queue the command while the device is offline, which is exactly what must not happen.

## Security

- scrypt (Node built-in) password hashes; server sessions in DynamoDB; cookie `__Host-kgp_session`,
  Secure, HttpOnly, SameSite=Strict; CSRF double-submit token header on every state-changing call.
- Login rate limit per IP and per account (DynamoDB counters with TTL).
- WebSocket: `POST /api/ws-ticket` returns a 30-second single-use ticket; `/ws?ticket=` consumes it.
  Each push is filtered by the user's allowed sites at send time.
- One `authorize(user, action, site)` function used by every route, export and WebSocket message;
  permission tests call every route as every role and from a wrong site.
- Security headers via CloudFront response headers policy (CSP, HSTS, frame-ancestors none).
- Simulated mode: `APP_ENV=local` only. The API refuses to start with `SIMULATOR_ENABLED=true`
  when `APP_ENV=production`, and the simulator package is not in the production build.

## Design approach (summary)

Control-room feel from utility panels: a live line diagram of sites as stations and devices as stops
on the Overview; a few reusable SVG instruments (fill level, dial with safe band, compass, signal head,
slot grid, number + sparkline + normal band). Colours from the brief, contrast-checked; state colours
only for device state and always with an icon or word. Barlow / Barlow Semi Condensed / IBM Plex Mono,
self-hosted, tabular numerals. Overview, Device detail and Login are built first and shown as
screenshots at 375 / 768 / 1440 px for approval before the other screens.

## What happens per phase

The feature flags in `packages/shared/src/features.ts` hide unfinished screens and buttons completely
(no dead buttons). Each phase ends with its tests green and a short demo script.

## As built in Phase 7 (AWS)

- **Entry points:** `apps/api/src/aws/{api,ws,ingest,scheduled}.ts`, bundled by `infra/build.mjs`.
  The logic is in `aws/handlers.ts` and is tested against the local database.
- **Live updates:** the browser asks `POST /api/ws-ticket` and gets the WebSocket address with the
  ticket; it connects straight to the API Gateway WebSocket stage (CloudFront does not forward to it).
  The Content-Security-Policy allows exactly that address. Connections are rows in the ephemeral table
  with the user's sites; each send checks them, as locally. Readings are sent one by one, not batched.
- **Timers:** EventBridge starts the `scheduled` Lambda every minute; it stays 55 seconds, checking
  command timeouts every second and offline alerts every 30 seconds, then runs the roll-up.
- **Only CloudFront may call the API:** CloudFront adds a secret header (from Secrets Manager); the
  API refuses requests without it, which also makes the viewer address CloudFront sends trustworthy
  for rate limits and the audit log.
- **Console address:** stored in SSM Parameter Store by the stack and read at start-up (the Lambdas
  cannot name the CloudFront distribution directly without a dependency loop).
- **No custom-resource Lambdas:** the web app is uploaded by `infra/deploy-web.mjs` after the stack,
  so every resource in the stack has a `kgp-console-` name.
- **Health counters** on the Live messages page come from the stored message log, not from memory,
  because each Lambda instance has its own memory.
