# API list

All routes under `/api`. JSON, Zod-validated, documented at `/api/docs` (OpenAPI). Every route goes
through `authorize(user, action, siteId)`; device routes resolve the device's site first, so a user
without that site gets `404` (not `403`, so device IDs at other sites are not revealed).
State-changing routes need the `X-CSRF-Token` header. Phase = when the route first exists.

Roles: A = Admin, O = Operator, V = Viewer. "Site" = limited to the user's allowed sites.

## Allowed web addresses

Requests that change data must come from `WEB_ORIGIN` or one of `EXTRA_WEB_ORIGINS` (comma-separated).
Locally the extra list defaults to the production preview, `http://localhost:4173`; in production it is
empty unless set. Anything else gets 403 `BAD_ORIGIN`.

## Auth and session

| Method | Path | Who | Phase |
|---|---|---|---|
| POST | `/auth/login` | public, rate-limited | 1 |
| POST | `/auth/logout` | any | 1 |
| GET | `/auth/me` | any (returns user, role, sites, CSRF token, feature flags) | 1 |
| POST | `/auth/change-password` | any (forced on first login) | 1 |
| POST | `/auth/forgot-password` | public, rate-limited, same reply whether or not the email exists | 3 (needs email) |
| POST | `/auth/reset-password` | public, single-use token, 30 min | 3 |
| POST | `/auth/logout-all` | any | 2 |
| POST | `/ws-ticket` → `{ticket, url?}`. In AWS `url` is the live-update address (API Gateway WebSocket); locally there is none and the browser uses `/api/ws` | any | 1 |

CLI, not HTTP: `pnpm create-admin --email … --name …` prints a one-time password and forces a change.

## Sites, devices, readings

| Method | Path | Who | Phase |
|---|---|---|---|
| GET | `/sites` | A O V, site | 1 |
| GET | `/fleet?site=&type=&status=&network=&alerts=&q=&cursor=` | A O V, site (devices + latest state + online + problems first) | 1 |
| GET | `/network-diagram` | A O V, site (sites, lines, stops; built from the database) | 1 |
| GET | `/devices/:id` | A O V, site | 1 |
| GET | `/devices/:id/readings?metric=&from=&to=&resolution=auto|raw|hour|day` | A O V, site | 1 |
| GET | `/devices/:id/readings.csv?…` | A O V, site | 5 |
| GET | `/device-types` | any (registry: metrics, units, labels, instruments) | 1 |

## Control (Phase 3, as built)

Every route checks the role and the device's site on the server. A device in another site answers 404.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/devices/:id/control` | A O V, site | Actions with labels and whether each is allowed now, mode (`legacy`/`json`), strong warning, open command, last 20 commands |
| POST | `/devices/:id/commands` {action auto/on/off/reboot, password, reason, acceptWarning?} | A O, site | 201. Refused if offline, if one is open, wrong password (5 per 15 min, then 429), legacy + Auto, GPS immobilise without a fresh reading at speed 0, strong-warning types without `acceptWarning` |
| GET | `/commands/:id` | A O V, site | Status fallback when the live connection is down |
| GET | `/commands/reboot-candidates?site=` | A O | Online, JSON, reboot-capable, not busy, in your sites |
| POST | `/commands/reboot` {siteId?, confirmCount, password, reason} | A O | 202. `confirmCount` must equal the current count. Runs in groups of 10 with a 2 s pause |

Command statuses: `sending`, `waiting`, `confirmed`, `sent_unconfirmed` (legacy), `no_reply` (after
`COMMAND_TIMEOUT_SEC`, default 10), `replied_late`, `failed`. Published with QoS 0 and never retained.
JSON format: `devices/{slug}/command` with `{commandId, action, expiresAt}`; reply on
`devices/{slug}/status` with `{commandId, result: ok|expired|error, output?}`. Legacy:
`devices/{slug}/telemetry/command` with the plain text `ON` or `OFF`.

## Alerts, settings, email (Phase 3, as built)

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/alerts?status=active\|unacknowledged\|all&site=&device=&page=&pageSize=` | A O V, sites | `all` = last 30 days |
| POST | `/alerts/:id/ack` {note 3–500} | A O, site | 409 if already acknowledged. Audited |
| GET | `/alert-rules` | A | Type rules (reference default or changed) and device rules |
| PUT / DELETE | `/alert-rules/types/:typeKey`, `/alert-rules/devices/:deviceId` | A | DELETE returns to the type rule or reference default. Audited |
| GET / PUT | `/settings` {alertEmails} | A, all sites | |
| POST | `/settings/test-email` | A | Sends to the signed-in Admin |
| GET | `/dev/outbox` | A | Development only; does not exist in production |
| GET | `/auth/options` | public | `{passwordResetByEmail}` |
| POST | `/auth/forgot` {email} | public | Same answer whether or not the email exists. Limits per IP and per email |
| POST | `/auth/reset` {token, newPassword} | public | Link works once, for 30 minutes; signs out every session |

Live connection events added: `{type:'command', command}` and `{type:'alert', alert}`, sent only to
people with access to the device's site. WhatsApp and SMS have an interface (`Channel`) and no code.

## Users and audit

| Method | Path | Who | Phase |
|---|---|---|---|

Open point: whether Operators and Viewers may read the audit log for their own sites. Default: Admin only.

## Management (Phase 2, as built)

All under `/api/manage`. Every route checks role **and** sites on the server; a device at a site the
person cannot see answers 404. State-changing routes need the `x-csrf-token` header.

| Method | Path | Who |
|---|---|---|
| GET | `/manage/devices` | A (own sites) |
| GET | `/manage/devices/export?archived=0|1` (JSON file) | A |
| GET | `/manage/devices/template` | A |
| POST | `/manage/devices/import` `{dryRun, file}`; max 500 rows; all-or-nothing after checks | A |
| GET / PUT | `/manage/devices/:id` (slug cannot change) | A |
| POST | `/manage/devices` | A |
| POST | `/manage/devices/:id/archive`, `/restore` | A |
| GET / POST | `/manage/sites` | A with all sites |
| PUT / DELETE | `/manage/sites/:id` (delete refused while devices or users use it) | A with all sites |
| GET | `/manage/discovered` (with suggested type and name) | A |
| POST | `/manage/discovered/:slug/ignore`, `/unignore` | A |
| GET / POST | `/manage/users` (POST returns a one-time password, shown once) | A with all sites |
| PUT | `/manage/users/:id` (role, sites; signs the person out everywhere) | A with all sites; last Admin protected |
| POST | `/manage/users/:id/disable`, `/enable`, `/reset-password` | A with all sites; not yourself |
| GET | `/manage/audit?month=&action=&result=&user=&device=&q=&page=&pageSize=` | A |
| GET | `/manage/audit.csv?…` (same filters; cells protected against spreadsheet formulas) | A |
| GET | `/manage/messages?minutes=&limit=&result=&q=` (with counts for the period, taken from the stored log) | A |
| GET | `/manage/messages/rejected` (last 24 hours) | A |

QR codes are drawn in the browser from the device page address; there is no QR token. Scanning
opens the normal device page, which needs sign-in and the right site.

## Admin tools and health

| Method | Path | Who | Phase |
|---|---|---|---|
| GET | `/health` (public: up/down only) | public | 1 |

## Billing and reports (Phase 5, as built)

Money is in whole paise and energy in whole Wh in every response. "site" means the route checks the
user's allowed sites and answers 404 for others, the same as for a site that does not exist.

| Method | Path | Who | Notes |
|---|---|---|---|
| GET | `/tariffs` | A O V | All versions, newest first. The built-in default (₹7.50/kWh, ₹25 fixed) applies when none is stored |
| POST | `/tariffs` {effectiveFrom yyyy-mm-01, ratePaisePerKwh, fixedPaisePerDeviceMonth, gst?} | A | New version, from the current month or later. Old versions never change. Audited |
| GET | `/billing/preview?month=yyyy-mm&site=` | A O V, site | Usage, flags and money for each device; nothing saved |
| GET | `/invoices?month=` | A O V, site | Invoices of the user's sites |
| POST | `/invoices` {month, siteId} | A O, site | Makes a draft. The month must be over. One open invoice per site and month (409) |
| GET | `/invoices/:id` | A O V, site | |
| POST | `/invoices/:id/recalculate` {computedAt} | A O, site | Drafts only: reads the readings and tariff again. `computedAt` is the version the screen shows; an older one gets 409 |
| POST | `/invoices/:id/lines/:deviceId/decision` {decision bill/exclude/undo, note} | A O, site | For a flagged line. Note 3–300 characters, printed on the invoice |
| DELETE | `/invoices/:id` | A O, site | Drafts only |
| POST | `/invoices/:id/issue` {computedAt} | A O, site | Refused while a flagged line has no decision, or without a seller address. Re-reads everything first and refuses (409) if it changed. Locks and numbers it |
| POST | `/invoices/:id/void` {reason} | A | Issued only. Keeps the number; frees the month for a new invoice |
| GET | `/invoices/:id/csv` | A O V, site | PDF: the invoice page prints cleanly; use the browser's "Save as PDF" |
| GET | `/reports/monthly?month=&site=` and `/reports/monthly.csv` | A O V, site | Per device: messages received vs expected, alerts, min/avg/max of the main reading, energy |
| GET | `/devices/:id/readings.csv?from=&to=` | A O V, site | Raw readings, at most 31 days |
| GET | `/analytics/energy?days=7\|30\|90&site=` | A O V, site | Daily use per site, solar generation apart |
| GET | `/analytics/compare?devices=a,b&metric=&days=` | A O V, site | 1–5 devices of one type, daily average |
| GET | `/analytics/fleet-mix` | A O V | Reporting / offline / never reported and Wi-Fi / LTE, overall and per allowed site |

Settings: `PUT /settings` also takes `seller {name, address, phone, email}` (Admin; printed on invoices).
Sites: `PUT /manage/sites/:id` also takes `billingName` and `billingAddress` (the "Bill to" block).
All CSV files start with a byte-order mark (Excel shows ₹ correctly) and cells that start with
`= + - @` are prefixed with `'` so a spreadsheet does not run them as formulas.

## Firmware updates

| Method | Path | Who |
|---|---|---|
| GET / POST | `/firmware` (upload `.bin`; size, type and version checked, SHA-256 computed on the server) | Admin |
| DELETE | `/firmware/:id` (only if it was never sent) | Admin |
| GET | `/firmware/:id/devices` (who can take it, and why not) | Admin |
| GET / POST | `/updates` (POST needs password and reason; answers 202 `{approval}`) | Admin |
| GET | `/updates/:id` | Admin |
| GET | `/fw/:job/:device/:secret` (the download; made for one device and one try, ends with it) | the device |
| GET | `/alerts/:id` (one alert and the earlier ones of its device) | who may see the device |
| GET | `/manage/audit/export` (all entries that fit the filters, `from` and `to` as India dates, for Excel and PDF) | who may see the log |
| GET / POST | `/manage/devices/:id/connection` (when and by whom the device's broker password was made; POST needs password and reason, makes a new one, answers it once, and disconnects the device) | Admin |
| GET | `/devices/:id/starter-code`, `/devices/:id/messages` | who may see the device; starter code: Admin, its Vendor |

## Approvals and notices

| Method | Path | Who |
|---|---|---|
| GET | `/notices` (what the bell shows) | everyone, own view |
| GET | `/approvals?status=`, `/approvals/:id` | Admin; others only their own requests |
| POST | `/approvals/:id/approve` {password}, `/approvals/:id/reject` {reason} | another Admin |

## WebSocket `/ws?ticket=…`

Client → server: `subscribe {scope: "fleet" | "device", deviceId?}`, `ping`.
Server → client (batched, max 1 message per second per connection):
`readings [{deviceId, at, values}]`, `deviceStatus [{deviceId, online, lastSeenAt}]`,
`alert {…}`, `command {cmdId, status}`, `pulse [deviceId]` (a real message arrived; drives the diagram).
Every server message is filtered by the connection's allowed sites at send time.
