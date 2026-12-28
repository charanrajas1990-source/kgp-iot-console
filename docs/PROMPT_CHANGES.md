# Where this plan differs from the brief

These need your OK. Each one says what the brief asks, what I propose, and why.

1. **IoT rule names cannot use `kgp-console-`.** IoT rule names allow only letters, digits and
   underscores. Proposal: `kgp_console_ingest`, `kgp_console_status`. Every other resource keeps
   `kgp-console-`.
2. **Commands are published with QoS 0, and the brief should say so.** "Never queue" is not enough:
   if a device uses a persistent session, IoT Core itself stores QoS 1 messages for it while it is
   offline (one hour by default) and delivers them on reconnect. QoS 0 plus a server-side online check
   plus `expiresAt` closes that.
3. **Reboot is not possible on the current firmware.** It only understands `ON` and `OFF`. Proposal:
   reboot is a per-device capability, hidden until that device's firmware is confirmed to support it
   (same rule as OTA). Otherwise Phase 3 would ship a button that cannot work.
4. **The legacy command topic sits under the telemetry topic** (`…/telemetry/command`). It works if the
   ingest rule filter is exactly `devices/+/telemetry`, but `devices/#` would ingest our own commands.
   Proposal: keep it for legacy devices, and use `devices/{slug}/command` for the JSON mode.
5. **Command expiry needs a device clock.** The device can only check `expiresAt` if it knows the time.
   Proposal: the generated firmware syncs time (NTP or modem network time) and refuses commands when it
   has no valid time; the server also refuses to publish to an offline device.
6. **Offline alerts are up to one minute late.** Silence produces no event, so a scheduled sweep has to
   find it, and EventBridge's smallest interval is one minute. The online/offline label on screen is still
   exact because it is computed from "last seen" each time it is shown.
7. **"Show Confirmed only after the device replies" also needs reported state.** A reply says the device
   received the command; only a reported relay field says it is actually on. Proposal: the device
   detail shows "Last command: Confirmed" separately from "Reported state", and leaves the second
   blank when the firmware does not send it.
8. **Hourly summaries are built by a job, not on every message.** DynamoDB cannot update min and max
   atomically together with sums, and late messages must be counted. A 5-minute rollup over raw
   readings is simpler and correct.
9. **The fleet list filters in memory.** For up to 500 devices, one query per site and filtering the
   result is faster and cheaper than an index per filter. It is still not a table scan.
10. **Docker is not installed on this laptop.** The brief requires Docker Compose. Proposal: you install
    Docker Desktop or OrbStack (free for personal use). Fallback if you prefer not to: an in-process
    MQTT broker (Aedes) and DynamoDB Local run with Java, with the same scripts.
11. **Node version.** "Current LTS supported by Lambda" is Node 24 (`nodejs24.x`), checked again when
    infrastructure is written. Your laptop has Node 26, which is newer; the repo pins 24 with `.nvmrc`.
12. **The 10-second reply timeout may be short for LTE.** It is configurable; default stays 10 s, and a
    late reply is recorded as "replied late" rather than silently flipping to Confirmed.
13. **Phase 1 includes "Admin login" but not forgotten password**, because that needs email (Phase 3).
    In Phase 1, an Admin resets a password from the command line.
14. **An Admin always has all sites.** An Admin limited to some sites could still add users or change
    sites for everyone. So the Admin role is stored with all sites, and Users and Sites screens need an
    Admin with all sites.
15. **A device's ID (its MQTT topic) cannot be changed after it is added.** Changing it would split its
    history and break the firmware. Archive it and add a new one instead. An archived device keeps its
    ID reserved; messages on its topic go to Discovered.
16. **The last Admin is protected with a counter, not a transaction.** One counter of active Admins is
    lowered only if it stays above zero, so two Admins removing each other at once cannot both succeed.
    This works on the local database and on DynamoDB.
17. **Forgotten password, before Phase 3:** an Admin presses Reset password and gives
    the person a one-time password, shown once. Changing a person's role or sites signs them out on
    every device.
18. **Device import is all-or-nothing, up to 500 rows.** The file is checked first (dry run); if any row
    is wrong, nothing is added. The brief did not set a limit; 500 matches the planned fleet size.

19. **Commands are sent with MQTT QoS 0 and never retained.** QoS 1 would let a broker or SDK hold a
    command and deliver it after a reconnect, which the brief forbids for motors and generators.
    The cost: a command lost on the network shows "No reply", and the person decides whether to try again.
20. **One open command per device is enforced with a per-device lock** (a conditional write), so two
    people pressing at once cannot both send. A legacy command keeps the lock for 3 seconds.
21. **A reply after the 10-second limit is shown as "Device replied late"**, not "Confirmed", and is
    recorded. The device may have acted, so the screen does not pretend it did not.
22. **"Fresh reading" for GPS Engine Immobilized** means received within 2 reporting intervals, with
    speed exactly 0.
23. **Alert defaults:** limits from the client's reference file, delay 0 s, quiet time 15 minutes after an
    alert ends, email on, offline alert on. A device that has never reported does not raise an offline
    alert. Acknowledging does not end an alert; it ends when the reading is back in range.
24. **Alert emails go to Admins and Operators of the site**, not Admins only as first assumed in open
    question 30, because the brief lets Operators acknowledge alerts. Each person can be turned off on the
    Users page, and all alert email can be turned off in Settings. Viewers never get them.
25. **Development email outbox.** Locally, emails are stored and shown to Admins, never delivered.
    Production refuses this setting; with the placeholder sender, production email is off and the
    Settings page says so.
26. **Reset link:** 32 random bytes, stored hashed, works once for 30 minutes, carried in the URL fragment
    so it does not reach server logs. A too-weak new password leaves the link usable.
27. **Reboot many** includes only devices that are online, use the JSON format and allow reboot. The
    person types the exact count; groups of 10 with a 2-second pause.
28. **Simulated JSON devices (development data):** the seed sets the first controllable device of each
    type to the JSON format so "Confirmed" can be seen locally. The client's real firmware is legacy.
29. **What is kept on the phone for offline viewing:** only the last copy of the signed-in user, the
    network diagram, the fleet list and device pages that were opened while online. Never commands,
    controls, alerts lists, history or anything that changes data. The saved copy of the user has its
    CSRF token removed. Everything saved is deleted on sign-in, sign-out and whenever the server says
    the session ended. A device page never opened online says there is no saved copy.
30. **Offline means "the server could not be reached"**, not only the phone's own offline flag (a Wi-Fi
    with no internet says "online"). The state of each device is then shown as "Last known: …".
31. **The service worker runs in production builds only**, not in the dev server, so development always
    shows fresh code. Tests for the installed app run against `vite build` + `vite preview` on port 4173.
    The API accepts that address locally (`EXTRA_WEB_ORIGINS`; empty in production unless set).
32. **New versions:** when a new version is downloaded, a bar offers "Reload now". The app never reloads
    by itself, so nobody loses a half-typed reason or note.
33. **Dropdowns are drawn by the app** (own arrow), because iPhone Safari ignores the height of its native
    dropdown and made it 23 px, below the 44 px touch target.
34. **Touch targets:** on touch screens, network diagram stops and device names in lists are 44 px tall.
    A browser test measures every button, link and field on the main screens on both phones.
35. **Fonts for Cyrillic, Greek and Vietnamese are not kept offline** (the console does not use them).
    Telugu will be added with its translation.
36. **EV charger energy is the sum of every rise** of `sessionEnergy` in the month, not "the peak of
    each session": the same result when sessions end at 0, and it still counts a session that was cut
    short. A drop that does not reach 0, or missing days, is flagged for review (question 20).
37. **Flags are never guessed away.** A meter reset, missing end or start of month, missing days or an
    unclear drop puts the device on hold. Its amount is not in the totals until an Admin or Operator
    chooses "Bill measured usage" or "Leave out", with a note. The note is printed on the invoice.
38. **Issue re-checks everything.** If readings or the tariff changed since the draft was calculated,
    issue is refused and the draft must be recalculated. What is issued is what was reviewed.
39. **New tariffs start on the 1st of the current month or later**, never in the past, so an old month
    can never be priced differently from its issued invoice.
40. **A seller address is required to issue** (Settings → Invoice details). The client's address is
    not known, so it is not invented (question 38).
41. **PDF is the browser's "Save as PDF"** of a print layout, not a server-made PDF. The API gives
    the invoice as CSV. Printed pages from a development build keep the "Simulated data" label.
42. **Development history.** `pnpm --filter @kgp/api seed-history` writes daily summaries from
    1 Sep 2026 for simulated devices, from a fixed energy model, with two planted problems in
    November 2026 (a meter reset at Tadepalligudem, a 3-day gap at Palakollu) so the review screens
    can be seen. Refused in production and without the simulator.
43. **A device is billed at the site it is in when the bill is made** (question 39).
44. **Invoice locking without transactions:** a lock item per site and month and a number-claim item
    per financial year, both with conditional writes (see DATA_MODEL). Checked on the local emulator,
    to be checked again on real DynamoDB in Phase 7.
45. **Admin pages moved into the Menu on wide screens** (Devices stays in the bar). With Analytics,
    Reports and Billing added, the bar no longer fitted at 1440 px. The Menu button shows a count when
    an admin page has something new.
46. **Today is marked "(today, so far)"** in daily charts and tables, so a part day does not look like
    a fall in use.
47. **Phase 6 skipped for now** (as the brief says, until the client confirms OTA support). OTA stays
    hidden; the firmware code generator waits with it.
48. **The browser opens the live-update WebSocket on the API Gateway address** given with the ticket,
    not through CloudFront. It is still our API; the browser never talks to IoT Core and holds no
    AWS keys. The page's Content-Security-Policy names that one address.
49. **The API refuses requests that do not come through CloudFront** (secret header). Without this,
    anyone could call the API Gateway address directly and fake their IP address in rate limits.
50. **IoT rule names use underscores** (`kgp_console_prod_telemetry`): AWS does not allow hyphens there.
    The CDK bootstrap roles carry the qualifier `kgpconsole`; AWS does not allow renaming them.
51. **Timers run in a Lambda that stays 55 seconds per minute**, because EventBridge cannot start
    anything more often than once a minute and command timeouts must be found within seconds.
52. **The web app is uploaded by a script after the stack** (`deploy-web.mjs --confirm`), not by a
    CDK custom resource, so no unnamed helper Lambda is created.
53. **TLS 1.2 minimum needs the client's own domain.** On the default `cloudfront.net` address AWS
    fixes the TLS policy. HTTPS is enforced either way.
54. **Strict Content-Security-Policy** (no inline scripts or styles). The production preview sends
    the same header, and a browser test opens the main screens on iPhone and Android settings and
    fails on any refusal.
55. **Lambda start/end log lines are off** (log level WARN for the platform): at 8.6 million messages
    a month they would cost more than the Lambdas. Errors are still logged and alarmed.
56. **Backup restore test** restores the three backed-up tables to copies, compares them with the
    live tables (the audit log entry for entry) and deletes only its copies. Its checks are tested
    locally; the restore itself needs AWS and runs after the first deploy.
57. **A hosted demo on Vercel** (asked for after Phase 7). `APP_ENV=demo` is simulated data by
    definition: an in-memory database inside the function, no broker, no email, no AWS settings
    allowed. It is labelled on every screen and served as a Vercel preview behind Vercel's login.
    Production still refuses simulated devices.
58. **The client's reference HTML is not in Git.** It lists staff email addresses and passwords, and
    the repository is public. It stays in the local `reference/` folder.
59. **The real console runs on Vercel and Supabase in Mumbai** (asked for: no demo, the real one), not on AWS.
    Nothing is simulated. Without a message broker and an always-running receiver no device can report yet, and
    every command is refused with that reason. See README, "The real console on Vercel and Supabase".
60. **A new look for the whole console** (the client found the first one plain). The header, page titles and
    sign-in stand on a deep teal deck; the overview has a drawn town with one landmark per device type,
    fed by live data and working as the type filter. No gradients, glass or glow, as the brief asks. The page
    behind the white panels is now a very light tint. Chart colours were chosen by a colour-blindness check.
61. **Blue and white, the client's logo and pictures** (asked for on 27 December 2026, with the client's newer prototype).
    The logo's two blues replace the teal. The small pictures (emoji) of the prototype stand beside each type and
    reading, although the first brief avoided emoji; names are always written too. The line diagram of sites and the
    drawn town on the overview are gone; "How your fleet connects" and the type buttons took their place.
62. **65 device types.** The prototype's 36 new types, and readings added to the street light, tank, parking, water quality and
    dustbin types. The tank can now switch its motor, as in the prototype. The five device programs of the client make up some
    numbers (water: dissolved oxygen, conductivity; dustbin: humidity; parking: stay, peak hours). Those are still not shown.
63. **Auto asks for its times** (asked for on 27 December 2026). A schedule can have a first and a last day. A device's own times
    win over its group's only during their period. When a person chooses Auto inside the ON time, the console switches the device
    ON at once instead of waiting for the next evening; saving times alone still switches nothing.
64. **An Admin can type a device's password** (asked for by the client on 28 December 2026) instead of the one the console makes.
    At least 10 characters with a letter and a number. It is kept only as a slow, salted hash, and after 10 wrong passwords in a
    minute for one device from one address the broker refuses that address until the minute is over.
65. **"How your fleet connects" is gone from the overview** (asked for on 28 December 2026); a device's own page keeps its data flow.
    The Users page is "Users & Roles" and shows the main role permissions, as in the client's prototype; the menu has "Administration".
66. The line "Publishes to devices/…/telemetry" is no longer on a device's page (28 December 2026). The topic is still in the
    starter code, on the QR label and in the form for adding a device.
67. **OTA Updates like the prototype** (28 December 2026): every device with its versions, a label (Update available, Up to date),
    progress and Push. "Push update to all eligible" makes one request for each device type, because each type has its own file;
    a second Admin still approves each.
68. **OTA Updates in boxes, and in the phone app** (28 December 2026): each device has its own box, like on the overview, at every
    screen size. The phone app has the same page under More, for Admins; uploading a firmware file stays on the website.
69. **The exact location of a device** (28 December 2026): in Add and Edit device, tap the map and drag the pin, use this phone's own
    position, or paste it from Google Maps; a location that is not in the list is added in the same form. The browser may now ask
    for the position (`geolocation=(self)`), only after the button is pressed. The second Admin sees the position in the request.
70. **The exact location on the device page** (28 December 2026): website and phone app show a map with the pin, the numbers and
    "Open in Google Maps". A device's own GPS comes first (`gps: {lat, lng}` in its message; the client's street lights already send
    latitude and longitude, which were ignored before), then the place an Admin set. With neither, the page says that only the area is known.
71. **Sites as boxes** (28 December 2026): each site is a compact box with its number of devices and Edit; its name opens its devices. "Position in lists" is only in the edit window.
72. **Lists as boxes on a phone** (28 December 2026): on a phone every row of every list (devices, users, alerts, schedules, bills, reports and the rest) is a box with its name on top, the facts in two columns and the buttons below. Computers keep the tables; print is unchanged.
73. **"Online" instead of "Reporting"** (28 December 2026) for a device that sends on time, everywhere; Devices in the menu has a Status filter: Online, Offline, Waiting for first data.
74. **Port 1883 for devices** (28 December 2026, wish of the client): MQTT without encryption, next to 8883. Every device still needs its own password. The client still has to confirm in writing that 1883 is not encrypted.
75. **"How this device's data flows" removed** (28 December 2026) from the device page, wish of the user.
76. **A photo for each device** (28 December 2026, wish of the client): added in Edit device (on a phone also with the camera), shown on the overview cards, the device page and the phone app. Whoever may see the device sees its photo; only people who manage devices change it.
77. **The look of the client's own admin site** (28 December 2026, wish of the client): a side menu in two groups (a drawer on phones and tablets) in place of the top navigation, a pale banner, number cards, a list view, tabs on the device page (Device details, Visual data, Logs), Active/Inactive from what the device measures, a sign-in card, and a Fleet summary report with blue tables. Not copied: "Efficiency" (the client said it is not needed) and "Est. Savings" (no rule for it is known; money is in rupees only).
78. **"Connect this device" at the bottom and closed** (28 December 2026, wish of the user): at the end of Device details until the first message; it opens by itself right after adding the device.
