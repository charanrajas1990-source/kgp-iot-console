# User guide

For everyone who uses the console: https://app.kgpinovation.in, or the phone app. What Admins do in addition is in
`docs/ADMIN_GUIDE.md`.

## Signing in

1. Type your email and password. At the first sign-in you choose your own password.
2. When the second step is on, type the 6-digit code from your authenticator app.
3. Five wrong passwords lock the account for 15 minutes. Ask an Admin when you have forgotten your password.

**My profile** (your name, top right): change the password, set up the second step, see where you are signed in, sign out
everywhere else, and switch on notifications for this device.

## What each role can do

| | Admin | Vendor | Operator (Worker) | Viewer |
|---|---|---|---|---|
| See devices, map, charts | all | own company's | assigned | assigned |
| ON, OFF, Auto, reboot | yes | own company's | assigned | no |
| Schedules and rules | yes | own company's | look only | schedules: look only |
| Acknowledge alerts | yes | own company's | assigned | look only |
| Reports | all | own company's | look only | look only |
| Audit log | all | own devices and users | own actions | no |

The full table is in the side menu under **Roles**; for an Admin or a Vendor, under **Users & Roles**, Show all permissions.

## The first screen

Total devices, how many are online, types, WiFi and LTE, and **Needs attention**: offline, outside a limit, a failed
command or update, or a rule that raised an alert. Choose a type or use the filters to narrow the list.

| Word | Meaning |
|---|---|
| Online | Sends its readings on time |
| Above / Below normal | A reading is outside its limit |
| Offline | Nothing heard for three reporting times |
| Waiting for first data | Added, but never connected |
| Update failed, Command failed | Open the alert to see why |

## Switching a device

1. Open the device. Under **Control** choose Auto, ON or OFF (the names fit the device, such as "Force Run").
2. Type your password and a reason, and confirm.
3. **Pending** becomes **Confirmed** when the device answers, or **Failed** when it does not within 30 seconds.

A device you set to ON or OFF stays that way until somebody changes it. **Auto** follows its schedule and rules. Nothing is
sent to a device that is offline, and nothing is kept for later.

**Auto with times:** when you choose Auto, an Admin or the device's vendor can set its ON and OFF times in the same window:
fixed times, or sunrise and sunset; the days of the week; always, or only from a first to a last day. Inside the ON time the
device switches ON shortly after you choose Auto. After the period it follows its group's schedule again, if there is one. The
same times can be set, changed and removed under **Schedule and Live view** on the device's page.

**Live view** makes a device report faster for a few minutes. **Reboot** restarts it.

## Alerts

You are told by the bell, on your phone if notifications are on, and by email when it is set up. Open an alert to see the
reading around it, how long it lasted and what happened before. **Acknowledge** it with a short note about what you did.
It ends by itself when the reading is normal again. The console is not a fire or gas alarm system.

## Schedules, rules, reports

- **Schedules:** fixed times or sunrise and sunset, days of the week, and exceptions for dates. The calendar shows them.
- **Automation:** "when this reading ... then ...", with the history of every run.
- **Reports:** seven reports by date, location, type and device; Excel or PDF for Admins and Vendors.

## When something does not work

| You see | Do this |
|---|---|
| Offline | Check the device's power, then its WiFi or SIM |
| "Controls are off while the device is offline" | Wait until it reports again |
| "You cannot open this page" | Your role does not include it. Ask an Admin |
| "Too many sign-in attempts" | Wait 15 minutes |

## A photo of each device

Open the device and press **Add photo** (people who manage devices see this). On a phone you can take the photo at once. Press **Save**. The photo then shows on the overview, on the device's page (press it to see it large) and in the phone app. To change or remove it, use **Edit device**. A new device gets its photo after it is approved.
