# KGP Inovation — Unified IoT Console

Monitoring console for KGP Inovation's devices. The browser talks only to our API; the API is the
only thing that talks to AWS. Everything below runs on a laptop with **no AWS account**.

Status: built and running as a demo with simulated devices; **not deployed for real use**. It runs on
DynamoDB or PostgreSQL (`docs/POSTGRES.md`). Phase 1 gave Login, Overview, Device detail, live readings and
history. Phase 2 added, for Admins: Devices (add, edit, archive, JSON import/export), Discovered devices,
Sites, Users and roles, Audit log with CSV, Live messages, and a printable QR label per device.
Phase 3 adds ON/OFF/Auto control with password and reason, reboot (one device, or many by typing the
count), Alerts with acknowledge, Alert limits, offline alerts, alert email, Settings, and forgotten
password by email. Phase 4 makes it an installable app (Android and iPhone home screen) that shows the
last readings saved on the phone when offline, with control off. Phase 5 adds Billing (monthly energy
invoices with review of flagged meters, issue and void, print or save as PDF), Reports (monthly table
and CSV), Analytics (energy per day, fleet mix, device comparison) and CSV of readings. Since then:
weekly schedules and automation rules, a map, seven reports in Excel and PDF, a Vendor role, a second
sign-in step, firmware updates over the air, and approvals by a second Admin.

> **Fire, smoke and gas alerts in this console are an extra view. They do not replace a certified
> alarm system.** The app says so on those devices, on the Alerts page and in every such email.

## Run it locally

Needs Node 24 LTS (Node 26 also works) and pnpm 10+.

```bash
pnpm install
cp .env.example .env
pnpm dev
```

`pnpm dev` starts, in order:

| Piece | Where | Notes |
|---|---|---|
| MQTT broker | mqtt://localhost:1883 | embedded (Aedes); development only, no TLS |
| DynamoDB emulator | http://localhost:8000 | embedded (dynalite); data kept in `.data/` |
| Seed | — | 5 sites, 34 **simulated** devices (all 29 types) |
| API | http://localhost:3100 | docs at http://localhost:3100/api/docs |
| Simulator | control on http://127.0.0.1:3999 | refuses to run when `APP_ENV=production` |
| Web | http://localhost:5173 | |

With Docker installed you can use the real DynamoDB Local and Mosquitto instead:
`docker compose up -d`, set `LOCAL_INFRA=docker` in `.env`, then `pnpm dev`.

### First Admin

```bash
pnpm create-admin --email you@example.com --name "Your Name"
```

It prints a one-time password once. You must change it at first sign-in.

### Simulator scenarios

```bash
curl -X POST localhost:3999/scenario -H 'content-type: application/json' -d '{"slug":"ohss-overhead-tank","mode":"alert"}'
```

Modes: `normal`, `offline` (stops sending), `bad` (malformed messages), `alert` (out-of-range values),
`ignore-commands` (never answers commands, to see "No reply").

Commands, development data only: the client's real firmware takes plain `ON`/`OFF` and never replies
("legacy"). So the confirmed path can be tried locally, `pnpm seed` sets the first controllable device
of each type (for example BOREWELL-MOTOR-01) to the JSON format with replies and remote reboot; the
simulator answers on `devices/{slug}/status`. The rest stay legacy and show "Sent, not confirmed".

Email, development only: `EMAIL_TRANSPORT=outbox` keeps emails in the local database and shows them to
Admins at Settings → Open the development outbox. Nothing is delivered. Production refuses this setting. `GET /state` lists devices; `POST /unregistered` publishes from an unknown device.

### The installable app (Phase 4)

The service worker exists only in a production build, so try installing and offline with:

```bash
pnpm --filter @kgp/web build && pnpm --filter @kgp/web preview   # http://localhost:4173, uses the same local API
```

In Chrome, DevTools → Application shows the manifest and service worker; Network → Offline shows the
offline view. Icons are made from the logo mark by `node apps/web/scripts-make-icons.mjs`.

### The phone app (Android and iPhone)

`mobile/` is one React Native (Expo) app for both. See `mobile/README.md`.

## Device code

`tools/device-code/check.sh <folder>` compiles the starter code of all 29 device types, for WiFi and for LTE,
with Arduino's own compiler for a real ESP32. It needs about 5 GB in `<folder>` and has never touched a real board.

## Tests

```bash
pnpm test            # unit, integration and permission tests (starts its own embedded broker and database)
pnpm test:postgres   # the server tests again, on a real PostgreSQL started for the run
pnpm --filter @kgp/api load-test     # 1,000 simulated devices, 20 people and commands together, 3 minutes
pnpm test:browser    # Playwright in Google Chrome at 375, 768 and 1440 px, plus the installed app on
                     # iPhone (WebKit) and Android (Chrome) settings; needs `pnpm dev` running
```

The browser tests create a development-only test Admin (`pnpm --filter @kgp/api e2e-user`, refused in
production) and write screenshots to `apps/web/screenshots/`.

## PostgreSQL (Supabase)

The console runs on DynamoDB or on PostgreSQL with the same code: set `DATABASE_URL` for PostgreSQL. See
`docs/POSTGRES.md` for setup, protections and the load test result.

## Known limits of the local setup

- The embedded DynamoDB emulator has no transactions. The code uses conditional writes instead,
  including an Admin counter for the last-Admin rule, and lock and number-claim items for invoices.
  These will be checked again on real DynamoDB in Phase 7.
- History only covers the time the simulator has been running, unless you back-fill development
  history: `pnpm --filter @kgp/api seed-history` (simulated devices only, refused in production).
  It adds daily data from 1 Sep 2026 with a planted meter reset and gap in November 2026, which the
  Phase 5 browser tests use.
- Real email needs Amazon SES with a verified domain and the client's sender address (open question 28).
  Until then the sender is a placeholder and production email is off.
- Phones were tested with Playwright's WebKit (Safari's engine) using iPhone settings, and Chrome using
  Android settings, on a Mac. Not yet on a real iPhone or Android phone: see `OPEN_QUESTIONS.md` 37.
- Command timeouts are checked once a second and offline alerts every 30 seconds, in the API process.
  In AWS a Lambda does the same, started every minute by EventBridge.

## AWS (Phase 7)

`infra/` is the AWS CDK app. Nothing is deployed without approval: see `docs/SERVER.md`.

```bash
cd infra && node build.mjs     # bundle the four Lambdas (fails if development code gets in)
npx cdk synth --quiet -c iotDataEndpoint=xxxx-ats.iot.ap-south-1.amazonaws.com   # local only
```

`pnpm test` includes the stack tests (names, no IoT things/certificates/policies, least privilege,
append-only audit log, headers, alarms, budget) and the AWS handler tests against the local database.

## The real console on Vercel and Supabase (Mumbai)

https://kgp-iot-console.vercel.app. Every push to `main` deploys: Vercel runs `node infra/vercel-build.mjs`. The API
runs as Vercel Functions in Mumbai (`bom1`) on one PostgreSQL in Supabase Mumbai. Nothing is simulated; the build
stops if demo or simulator code gets in.

First time:

1. `pnpm live-setup` in a terminal. It asks for the database address and password (hidden, kept in no file), makes
   the tables and the first Admin, shows that person's one-time password once, and copies the address.
2. Vercel, Settings, Environment Variables: add `DATABASE_URL` for **Production only**, marked Sensitive. Remove
   `DEMO_BACKEND_URL` and `DEMO_PASSWORD`. Keep `ENABLE_EXPERIMENTAL_COREPACK=1`.
3. Redeploy, sign in, choose a new password, then add the sites, a second Admin and the devices.

While `DEMO_BACKEND_URL` is set, Vercel serves only the pages and passes `/api` to the demo on Render. If neither it
nor `DATABASE_URL` is set, the build fails and the site stays as it was. Preview deployments never open the database.

What this set-up does not do:

- **Devices cannot report or be switched.** That needs a message broker and a receiver that is always running
  (client scope 14, DEP-02). Vercel cannot hold that connection. Until then devices say "Waiting for first data"
  and commands are refused with the reason.
- **Timed jobs run only while someone uses the console** (expired requests, data clean-up).
- **No email.** `EMAIL_TRANSPORT` is off.
- **Free Supabase plan:** 500 MB, paused after about a week without use, no daily backups (the scope asks for them, DEP-06).

If the database password changes, update `DATABASE_URL` and redeploy; phones must then turn notifications on again.

## Hosted demo

A **demo with simulated devices only**, for showing the console without the client's AWS setup. It is
not the production setup. Every screen shows "SIMULATED DATA". `APP_ENV=demo` refuses real devices,
email, AWS console settings and any database table not named `kgp-console-demo-*`.

Accounts: `admin@`, `approver@` (a second Admin, who agrees to important actions), `vendor@`, `operator@` (two sites only) and `viewer@demo.kgp.invalid`, all with the password
in `DEMO_PASSWORD` (12+ characters; kept in `.env.demo` locally, never committed).

### On one free server: Render

`render.yaml` describes a free Render web service. One process holds the database emulator in memory,
the API and the web pages, so everyone sees the same data. On the free plan the server sleeps after
about 15 minutes without visitors; the next visit takes about a minute and the data starts fresh.

1. Sign in at https://render.com with GitHub (the free plan).
2. New > Blueprint > choose this repository. Enter a `DEMO_PASSWORD` when asked.
3. Render builds and starts it at `https://kgp-console-demo.onrender.com` (or the name it shows).

Locally, the same thing: `pnpm --filter @kgp/web build && DEMO_PASSWORD=… pnpm --filter @kgp/api demo-serve`.

## Documents

- `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API.md`
- `docs/REFERENCE_NOTES.md`: what was taken from the client's HTML file, and its problems
- `docs/PROMPT_CHANGES.md`: where this build departs from the brief, and why
- `OPEN_QUESTIONS.md`: facts only the client can give; defaults used until then
- `docs/HANDOVER.md`: notes for the client, including the fire, smoke and gas statement
- `docs/SERVER.md`: the console's own server in AWS (broker, receiver, API): setting up, updating, restoring
- `docs/DEPLOY.md`: the earlier design with AWS IoT Core; deploying to AWS, rollback, backup restore test, Lambda permissions
- `docs/USER_GUIDE.md`: for everyone who uses the console
- `docs/ADMIN_GUIDE.md`: day-to-day guide for KGP's Admins
- `docs/COSTS.md`: monthly AWS cost estimate and what changes it
