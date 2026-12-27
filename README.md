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

`infra/` is the AWS CDK app. Nothing is deployed without approval: see `docs/DEPLOY.md`.

```bash
cd infra && node build.mjs     # bundle the four Lambdas (fails if development code gets in)
npx cdk synth --quiet -c iotDataEndpoint=xxxx-ats.iot.ap-south-1.amazonaws.com   # local only
```

`pnpm test` includes the stack tests (names, no IoT things/certificates/policies, least privilege,
append-only audit log, headers, alarms, budget) and the AWS handler tests against the local database.

## Hosted demo

A **demo with simulated devices only**, for showing the console without the client's AWS setup. It is
not the production setup. Every screen shows "SIMULATED DATA". `APP_ENV=demo` refuses real devices,
email, AWS console settings and any database table not named `kgp-console-demo-*`.

Accounts: `admin@`, `approver@` (a second Admin, who agrees to important actions), `vendor@`, `operator@` (two sites only) and `viewer@demo.kgp.invalid`, all with the password
in `DEMO_PASSWORD` (12+ characters; kept in `.env.demo` locally, never committed).

### On one free server (recommended): Render

`render.yaml` describes a free Render web service. One process holds the database emulator in memory,
the API and the web pages, so everyone sees the same data. On the free plan the server sleeps after
about 15 minutes without visitors; the next visit takes about a minute and the data starts fresh.

1. Sign in at https://render.com with GitHub (the free plan).
2. New > Blueprint > choose this repository. Enter a `DEMO_PASSWORD` when asked.
3. Render builds and starts it at `https://kgp-console-demo.onrender.com` (or the name it shows).

Locally, the same thing: `pnpm --filter @kgp/web build && DEMO_PASSWORD=… pnpm --filter @kgp/api demo-serve`.

### On Vercel (https://kgp-iot-console.vercel.app)

Every push to `main` on GitHub deploys automatically: Vercel runs `node infra/vercel-build.mjs` (see
`vercel.json`) and publishes the result. Pushes to other branches make preview deployments behind
Vercel's sign-in. Settings on Vercel: `DEMO_PASSWORD` (sensitive) and `ENABLE_EXPERIMENTAL_COREPACK=1`
(so Vercel uses the pnpm version in `package.json`). By hand: `node infra/vercel-build.mjs && vercel deploy --prebuilt --prod`.

**Set up now:** Vercel has `DEMO_BACKEND_URL=https://kgp-console-demo.onrender.com`, so it serves only
the pages and passes every `/api` request to the one Render server above. Visitors keep using the
Vercel address and all share one copy of the data. Remove that setting (and redeploy) to go back to
the API running as Vercel Functions, where each copy keeps its own data.

### On Vercel in Mumbai with Supabase (code ready, not switched on)

With `DATABASE_URL` set and `DEMO_BACKEND_URL` removed, the API runs as Vercel Functions in Mumbai (`bom1`)
and every copy shares one PostgreSQL. Use a **new** Supabase project in Mumbai (`ap-south-1`), for the demo only.

1. Supabase: the project's **Connect** button, **Transaction pooler** (port 6543); copy the address and put the database password in it.
2. Vercel, Settings, Environment Variables: add `DATABASE_URL` (sensitive) with that address, remove `DEMO_BACKEND_URL`.
3. Redeploy. The first visit makes the `kgp-console-demo-*` tables and fills them; later visits reuse them.

To go back, set `DEMO_BACKEND_URL` again and redeploy. The free Supabase plan holds 500 MB, pauses a project
after about a week without use, and allows two active projects. `MESSAGE_LOG_DAYS` (1 to 7) limits the message log.

### On Vercel with shared AWS tables (needs a paid AWS account)

Vercel runs several copies of the function, so the in-memory demo signs people out at random there.
`apps/api/src/demo/vercel.ts` instead keeps everything in the demo's own DynamoDB tables, reached
through Vercel OIDC for a role limited to those tables. Not set up: it needs an AWS account.
`apps/api/test/demo.test.ts` runs two copies on one database to prove the shared version.

## Documents

- `docs/ARCHITECTURE.md`, `docs/DATA_MODEL.md`, `docs/API.md`
- `docs/REFERENCE_NOTES.md`: what was taken from the client's HTML file, and its problems
- `docs/PROMPT_CHANGES.md`: where this build departs from the brief, and why
- `OPEN_QUESTIONS.md`: facts only the client can give; defaults used until then
- `docs/HANDOVER.md`: notes for the client, including the fire, smoke and gas statement
- `docs/DEPLOY.md`: deploying to AWS, rollback, backup restore test, Lambda permissions
- `docs/ADMIN_GUIDE.md`: day-to-day guide for KGP's Admins
- `docs/COSTS.md`: monthly AWS cost estimate and what changes it
