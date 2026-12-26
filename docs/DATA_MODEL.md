# Data model (DynamoDB)

Five tables, split by how long the data lives and whether it needs backups. On-demand capacity.
Names get the `kgp-console-` prefix in AWS. Times are stored as UTC ISO strings; IST (Asia/Kolkata)
is used only for bucket keys that people reason about (hour, day, month, financial year).

| Table | Holds | TTL | PITR |
|---|---|---|---|
| `main` | sites, devices, latest state, users, commands, alerts, alert rules, tariffs, invoices, firmware, rollouts, discovered devices, settings, counters | no | **on** |
| `telemetry` | raw readings, de-duplication markers | 90 days (configurable) | off (expiring by design) |
| `summaries` | hourly and daily per-device rollups | no | **on** |
| `audit` | audit log, append-only (API role gets `PutItem` + `Query` only) | no | **on** |
| `ephemeral` | sessions, WebSocket tickets and connections, rate-limit counters, raw message log, rejected messages | hours to 7 days | off |

`main` has two sparse GSIs (`GSI1`, `GSI2`) with generic `GSI1PK/GSI1SK`, `GSI2PK/GSI2SK`.

## main

| Entity | PK | SK | GSI | Notes |
|---|---|---|---|---|
| Site | `SITE#<siteId>` | `META` | GSI1 `SITES` / name | name, district, line order, billTo {name, address, gstin?} |
| Device | `DEV#<deviceId>` | `META` | GSI1 `SITE#<siteId>` / `DEV#<deviceId>#META` | name, **slug (immutable, = topic key)**, typeKey, network WiFi/LTE, vendor, expectedIntervalSec (15), commandMode legacy/json, capabilities {reboot, ota}, fwVersion, archivedAt, qrToken |
| Slug index | `SLUG#<slug>` | `SLUG` | | deviceId; written in the same transaction as the device so slugs stay unique |
| Latest state | `DEV#<deviceId>` | `STATE` | GSI1 `SITE#<siteId>` / `DEV#<deviceId>#STATE` | values, lastSeenAt, deviceTime, readingAt per metric, openAlertCount, lastCommand summary. Updated only if the reading is newer |
| Command | `DEV#<deviceId>` | `CMD#<createdAt>#<cmdId>` | GSI2 `CMD#<cmdId>`; GSI1 `CMDFAIL` / time (sparse, failed or no-reply only) | action, label shown, mode, userId, reason, status (Sending, Waiting, Sent-not-confirmed, Confirmed, Failed, No reply, Expired), publishedAt, expiresAt, repliedAt, deviceMessage |
| Command lock | `DEV#<deviceId>` | `CMDLOCK` | | conditional put; blocks a second command while one is pending; auto-expires at command expiry |
| Alert | `DEV#<deviceId>` | `ALERT#<openedAt>#<alertId>` | GSI1 `ALERTS#OPEN#<siteId>` / openedAt (removed when closed) | ruleId, metric, value, level, status open/acknowledged/closed, ackBy, ackNote, closedAt |
| Alert rule | `RULES` | `TYPE#<typeKey>#<ruleId>` or `DEV#<deviceId>#<ruleId>` | | metric, low/high, delaySec, cooldownSec, severity, enabled. Device rules override type rules. Seeded from the HTML limits plus an offline rule per type |
| Rule state | `DEV#<deviceId>` | `RULESTATE#<ruleId>` | | breachingSince, lastFiredAt (for delay and cooldown) |
| User | `USER#<userId>` | `META` | GSI1 `USERS` / name | email, name, role, siteIds or `*`, passwordHash (scrypt params + salt), mustChangePassword, disabledAt |
| Email index | `EMAIL#<lowercase email>` | `EMAIL` | | userId; unique via transaction |
| Admin counter | `COUNTER` | `ADMINS` | | changed in the same transaction as any role change or removal, with condition `count > 1` when an Admin is removed or demoted |
| Tariff | `TARIFF` | `<effectiveFrom yyyy-mm-dd>` | | ratePaisePerKwh, fixedPaisePerDeviceMonth, gst {enabled, rateBp, gstin, sac}, createdBy. Never edited, only superseded; put with a "does not exist" condition. The version in force on the 1st of a month bills that whole month |
| Invoice | `INV#<invoiceId>` | `META` | GSI1 `INVOICES` / `<yyyy-mm>#<siteId>#<createdAt>` | siteId, month, status draft/issued/void, tariff copy, seller and bill-to copies, **lines kept inside the item** (device, opening/closing kWh and times, usageWh, flags, notes, decision, paise), totals, computedAt, number, issuedAt/By, voidedAt/By, voidReason. Every write has a status condition; issued items change only to void |
| Invoice lock | `INVLOCK#<siteId>` | `<yyyy-mm>` | | invoiceId. One open invoice per site and month: made with a "does not exist" condition; taken over if its invoice is missing or void |
| Invoice number claim | `INVNO#FY<2026-27>` | `<seq, 6 digits>` | | invoiceId, state. Issue claims the next free number with a conditional put, then issues the invoice with a condition. A claim left by a failed issue is marked abandoned and reused, so numbers have no gaps |
| Firmware | `FW#<fwId>` | `META` | GSI1 `FW#<typeKey>` / version | version, sha256, size, s3Key, notes, uploadedBy |
| Rollout | `ROLLOUT#<id>` | `META` / `TARGET#<deviceId>` | | stages, failure threshold, IoT Job id, per-device status from IoT Jobs only |
| Discovered device | `DISC` | `<slug>` | | firstSeen, lastSeen, messageCount, lastBody (truncated), status new/ignored |
| Settings | `SETTINGS` | `GLOBAL` | | command reply timeout (10 s), raw retention days (90), feature flags, sender email |

**Fleet list** = one GSI1 query per allowed site (`SITE#<id>`), returning META and STATE items together,
joined in memory. With 500 devices over a handful of sites this is a few small queries, and filtering by
type, status, network and alerts happens in memory on that result. Search and pagination are applied
on the server. No scans.

## telemetry

| PK | SK | Attributes |
|---|---|---|
| `<deviceId>` | `T#<receivedAt>#<shortMsgId>` | values, deviceTime?, unknownFields?, ttl |
| `<deviceId>` | `DUP#<deviceTime or body hash>` | ttl 1 day. Conditional put; if it exists the message is a duplicate |

24-hour charts query raw readings. 7 and 30 days read hourly summaries. Custom ranges pick raw up to
48 h and hourly or daily beyond.

## summaries

| PK | SK | Attributes |
|---|---|---|
| `<deviceId>#H` | `<yyyy-mm-ddTHH>` (IST) | per metric: count, sum, min, max, first, last, firstAt, lastAt |
| `<deviceId>#D` | `<yyyy-mm-dd>` (IST) | same. Each metric also has rise (sum of increases), drops and zeroDrops, counted across hour edges when merged |

A job every 5 minutes rolls up closed hours from raw readings (and re-rolls an hour if a late
out-of-order message lands in it). Daily items are built from hourly. Billing reads daily items only:
the last reading before the month (opening), the last reading in it (closing), rises and drops.
DynamoDB transactions are not used: the local emulator has none, and conditional single writes are
enough for the invoice lock and numbers above.

## audit

| PK | SK | GSI |
|---|---|---|
| `AUDIT#<yyyy-mm>` (IST) | `<at>#<id>` | GSI1 `USER#<userId>` / at; GSI2 `DEV#<deviceId>` / at |

Fields: at, userId, userName, deviceId?, deviceName?, action, reason?, result (ok, denied, failed),
detail, ip. Filters: month range, user, device, action. CSV export streams the same queries.

## ephemeral

| Item | PK | TTL |
|---|---|---|
| Session | `SESS#<sha256(token)>` (raw token only in the cookie) | 12 h idle / 7 days absolute |
| User's sessions | GSI1 `USER#<userId>#SESS` | used for "log out everywhere" and on password change |
| WS ticket | `WST#<sha256(ticket)>` | 30 s, consumed with a conditional delete |
| WS connection | `WSC#<connectionId>` (GSI1 `WSC`) | 2 h; userId, siteIds, subscriptions |
| Rate limit | `RL#<login|cmdpw>#<ip or userId>#<window>` | window length |
| Message log | `LOG#<yyyy-mm-ddTHH:mm>` / `<at>#<id>` | 7 days; topic, raw body (capped 4 KB), result |
| Rejected | `REJ#<yyyy-mm-dd>` / `<at>#<id>` | 7 days; topic, body, reason |
