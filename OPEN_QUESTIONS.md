# Open questions for KGP Inovation

Each item has the default the build uses until it is answered. Defaults live in config
(`.env` / `settings`), never in code. "Blocks" says the first phase that cannot be finished
correctly without the answer.

## Device messages and firmware

| # | Question | Default until answered | Blocks |
|---|---|---|---|
| 1 | Real MQTT topic and two or three real messages per live device type (copy from the IoT Core "MQTT test client", subscribed to `#`, for one minute). The Arduino sketch in the HTML cannot connect to IoT Core, so the firmware that is running must differ from it. | `devices/{slug}/telemetry`, body `{"device":…, "values":{…}}` | Phase 7 (adapter is one file) |
| 2 | Does the firmware send a timestamp? Are device clocks set (NTP or network time)? | Server receive time only; device time stored if a `ts` field appears | 3 (command expiry on the device needs a clock) |
| 3 | Does the firmware accept ON/OFF, and does it reply? On which topic? | Legacy plain `ON`/`OFF` on `devices/{slug}/telemetry/command`, shown as "Sent, not confirmed", Auto disabled | 3 |
| 4 | Does any firmware support **reboot**? The HTML only understands ON and OFF. | Reboot hidden for a device until its firmware is marked as supporting it | 3 |
| 5 | Does telemetry report the actual relay/output state (on or off)? | Show "Last command sent" only, never "Device is ON", unless a reported field exists | 3 |
| 6 | What does "Auto" mean on the device (local schedule, sensor rule)? | Auto available only in JSON command mode | 3 |
| 7 | Which LTE modem is used (SIM800L generally cannot do the TLS 1.2 that IoT Core needs)? Which Wi-Fi boards? | ESP32 + SIM7600 in generated code | 6 |
| 8 | MQTT client ID = IoT thing name? (Allows instant disconnect detection via lifecycle events.) | Online state from "last seen" only | none |
| 9 | Do devices connect with a persistent session (clean session false)? | Commands are published QoS 0 so IoT Core never queues them | 3 |
| 10 | Does the firmware support OTA (AWS IoT Jobs or HTTP download)? | OTA hidden | 6 |
| 11 | Allowed values for text fields (traffic phase, pump, lid, gas/smoke/fire status, connector, ignition, recording, mode, schedule, wind direction). | Any short text accepted and shown; alert rules only on numbers | 3 |
| 12 | When do "today" counters reset (device midnight, IST midnight, or power-on)? Affects entries, exits, parking revenue, flow and rain totals, motion events, faults. | Treated as resetting counters; drops are recorded as resets, not negative usage | 5 |

## Fleet and sites

| # | Question | Default | Blocks |
|---|---|---|---|
| 13 | Which device types are live, and how many devices? | All 29 supported, sized for 50, tested at 500 | none |
| 14 | How often does each type send? | Every 15 s; offline after 45 s without a message | none |
| 15 | Real list of sites and their order along each line (for the network diagram). Are Wi-Fi and LTE devices at the same site on different "lines"? | The 5 sites from the HTML, alphabetical; one line per network type | 1 (design review only) |
| 16 | Is "vendor" the make of the equipment KGP's unit is fitted to (Signify, Kirloskar…)? | Free-text "Equipment make" field | none |
| 17 | Alert limits for types the HTML gives none (street light, smart meter, solar, weather, valve, EV, GPS, gateways, smart home, irrigation controller, flow meter). | Only the offline alert for those types | none |
| 18 | GPS tracker: does it send latitude/longitude, or only the place name? | Place name text; no map | none |

## Energy billing

| # | Question | Default | Blocks |
|---|---|---|---|
| 19 | Is `energy` on street lights and smart meters a lifetime meter register (never resets except on replacement)? | Yes; a drop is flagged as a meter reset for review | 5 |
| 20 | EV charger: does each session have an ID or a start/end message? `sessionEnergy` alone can only be summed by detecting drops. | Sum of every rise of `sessionEnergy` in the month (a drop to near 0 starts a new session); a drop that does not reach 0, or missing days, is flagged for review | 5 |
| 21 | Who receives the bills? One customer per site? Billing address? | One customer per site. "Bill to" name and address are set per site (Sites → Edit); the site name is used until then | 5 |
| 22 | Is GST needed? GSTIN, rate, HSN/SAC code? | GST off | 5 |
| 23 | Invoice number format, and does it restart each financial year (April)? | `KGP/2026-27/0001`, restarts each April | 5 |
| 24 | If the tariff changes mid-month, split the month or use the rate on the 1st? | Rate in force on the 1st applies to the whole month | 5 |
| 25 | Does the ₹25 fixed charge apply to every metered device, including EV chargers? | Street lights, smart meters and EV chargers; not solar | 5 |
| 26 | Rounding: per line or on the total, and to the rupee or paisa? | Whole paise per line, half-up; total is the sum of lines | 5 |

## Accounts, hosting, legal

| # | Question | Default | Blocks |
|---|---|---|---|
| 27 | AWS account and the region where IoT Core runs today; existing rules on `devices/#` that our rule must not clash with. | `ap-south-1`, nothing assumed | 7 |
| 28 | Domain name for the console, and the sender email for notifications. SES needs domain verification and production access. | `console.example.invalid`, `no-reply@example.invalid` | 3 (real email), 7 |
| 29 | Do KGP's own customers need logins? | No, one company only | none |
| 30 | Who should receive alert emails by default? | Admins and Operators of the site (each can be turned off) | none |
| 31 | May Operators and Viewers see the audit log for their own sites? | Admin only | 2 |
| 32 | The logo as a vector file (SVG/AI/PDF). The HTML has a small mark only. | Redrawn mark from the HTML, recoloured | 1 (design review) |
| 33 | Is there a certified fire alarm system at sites with fire, smoke and gas devices? (The app will say it is not one.) | Disclaimer shown on those devices, the Alerts page, alert emails and the handover notes | none |
| 34 | Data retention and privacy: may GPS and CCTV gateway data be stored 90 days? | 90 days raw, summaries kept | 1 |
| 35 | When will the firmware send replies (JSON on `devices/{slug}/command`, reply on `/status`)? Until then commands say "Sent, not confirmed" and Auto is off. | All real devices legacy | none |
| 36 | Alert delay and quiet time per device type, if the client has preferences. | Delay 0 s, quiet time 15 min | none |
| 37 | Can someone at KGP check the installed app on a real iPhone and a real Android phone used on site (models, iOS and Android versions)? Tested so far with iPhone and Android settings in WebKit and Chrome on a Mac. | Recent iPhone (iOS 17+) and Android (Chrome 120+) | none |
| 38 | KGP Inovation's details for invoices: registered address, phone, email (and GSTIN if GST is turned on). Invoices cannot be issued without an address. | Name "KGP Inovation"; the rest empty until an Admin fills Settings → Invoice details | 5 (issue only) |
| 39 | When a device moves to another site mid-month, which site pays for that month? | The site it is in when the bill is made, for the whole month | none |
| 40 | Should invoices be emailed to customers, or only printed / saved as PDF? | Print or save as PDF from the browser; no email | none |
| 41 | Who receives AWS alarms and budget warnings (an email address that someone reads)? | None until given: alarms are recorded but not sent | 7 (operations) |
| 42 | Monthly AWS budget for the console. | USD 60 (estimate in `docs/COSTS.md`: about 45–55 for 50 devices every 15 s) | none |
| 43 | Who runs the backup restore test, and how often? | Once after the first deploy, then every 3 months, by whoever maintains the console | none |
| 44 | How long to keep server logs? | 30 days | none |
