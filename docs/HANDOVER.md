# Handover notes for KGP Inovation

Started in Phase 3, updated in Phase 4. Later phases add operating, backup and deployment notes here.

## Fire, smoke and gas: not an alarm system

Fire, smoke and gas readings and alerts in this console are **an extra view only**. They **do not
replace a certified fire alarm or gas detection system**, and must not be relied on to protect people
or property. Alerts depend on the device, the mobile or Wi-Fi network, AWS, email delivery and someone
reading the email; any of these can fail or be delayed. The console says this on every fire, smoke and
gas device, on the Alerts page and in every such alert email.

## Remote control

- A command is sent only while the device is online, and only once. Nothing is queued or retained, so a
  motor or generator will not start later when a device reconnects.
- Today's firmware takes plain ON/OFF and never replies. The console then shows "Sent, not confirmed":
  check the equipment on site. Auto is not offered for these devices.
- With reply-capable firmware the console shows "Confirmed by device" only after the device answers;
  otherwise "No reply" after 10 seconds. "No reply" means the result is unknown, not that nothing happened.
- Motors, generators, industrial machines, traffic signals, smart meters and EV chargers ask the person
  to confirm it is safe first. Every command needs the person's password and a reason, and is in the
  audit log.

## Alert emails

Admins and Operators get alert emails for their sites. Each person can be turned off on the Users page,
and all alert emails can be turned off in Settings. Real delivery needs Amazon SES with the client's
verified domain and sender address (see `OPEN_QUESTIONS.md`, question 28).

## Installing on phones

- **Android (Chrome):** open the console, tap the menu (three dots), then "Install app".
- **iPhone (Safari):** open the console, tap Share, then "Add to Home Screen". The console shows this
  hint once on iPhones, and the menu has an "Install app" page with the steps.

## Without a connection

The installed app opens without internet and shows the last readings saved on that phone, with the time
they were saved and "Last known" next to each device's state. All control is off until the connection is
back, and nothing is queued. Signing out deletes everything saved on the phone, so on a shared phone,
always sign out.

## Energy bills

- **Usage** is the closing meter reading minus the opening reading for the month, in India time.
  EV chargers: the total energy of all charging sessions. Solar is shown as generation and never billed.
- **Before the first invoice**, an Admin fills Settings → Invoice details (address required), and
  each site's "Bill to" name and address (Sites → Edit).
- **Tariff:** ₹7.50 per kWh plus ₹25 per device per month, until an Admin adds a new version under
  Billing → Tariff. A new version starts on the 1st of a month (this month or later). Old invoices
  never change.
- **Flagged devices** (meter reset, missing days, missing start or end) are held. Someone must choose
  "Bill measured usage" or "Leave out" with a note before the invoice can be issued. Nothing is estimated.
- **Issued invoices are locked** and numbered `KGP/2026-27/0001`, restarting each April. To correct
  one, an Admin voids it (the number stays, marked void) and a new invoice is made.
- **PDF:** open the invoice and press "Print or save as PDF", then choose "Save as PDF".

## Running in AWS

- Setup, updates, rollback and the backup restore test: `DEPLOY.md`. Day-to-day use: `ADMIN_GUIDE.md`.
  Monthly cost estimate: `COSTS.md`.
- AWS sends alarm emails (errors, no device messages for 15 minutes, timers stopped, budget) to the
  alarm address, once someone confirms the subscription email.
- Point-in-time backups cover devices, users, alerts, invoices, daily summaries and the audit log for
  35 days. Raw readings (90 days) are not backed up; the daily summaries are.
