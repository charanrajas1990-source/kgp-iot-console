# Admin guide

For the people at KGP Inovation who run the console day to day. The technical setup is in
`DEPLOY.md`; how each feature behaves is in `HANDOVER.md`.

## First sign-in

1. Open the console address and sign in with the one-time password you were given.
2. Set your own password (at least 10 characters; a short sentence is easy to remember). The one-time password stops working.
3. Install it on your phone if you like: see "Installing on phones" in `HANDOVER.md`.

## People

- **Users** (menu → Administration → Users & Roles): add a person with their email, role and sites. They get a one-time
  password to pass on in person or by phone, never by email or chat.
- **Roles:** Admin can do everything. Operator can control devices, acknowledge alerts and make
  bills for their sites. Viewer can only look. Each person sees only the sites they are given.
- **Someone leaves:** disable them at once. They are signed out everywhere, including live screens.
- The last Admin cannot be removed or demoted, so the console always has one.

## Devices

- **New device:** add it under Devices (menu), or accept it from Discovered devices when it has
  already started sending. Its slug must match the topic it sends on.
- **Moved or replaced:** edit its site. A replaced energy meter shows as "meter reset" on the next
  bill, for review.
- **Exact location:** in Add device or Edit device, tap the map and drag the pin to the spot. Standing next to the
  device with your phone, choose "Use my current location". You can also paste the position from Google Maps.
  The device page shows it on a map. A device with its own GPS, such as the street lights, shows the place its GPS sends.
  A location that is not in the list: choose "+ Add a new location" under Site.
- **Labels:** each device page has a printable QR label that opens that device in the console.
- Archived devices stop counting and showing, but their history is kept.

## Approvals

These wait for a second Admin: adding, importing or deleting a device, a firmware update, rebooting many
devices at once or at a chosen time, a new user, and a change of role.

1. The person does the action as usual, with password and reason. The console checks it and says "Sent for
   approval". Nothing has happened yet.
2. Other Admins see it at the bell, by email if email is set up, and under **Menu, Approvals**.
3. The Admin reads "What will happen" and approves with their password, or rejects with a reason. Everything is
   checked again at that moment, then done.
4. The person who asked is told by the bell.

A request ends after 48 hours if nobody decides. Nobody can approve their own request, except when there is only
one Admin. **Have at least two Admins**, so that there is always a second person. After a new user is approved, use
"Reset password" on the Users page to get their one-time password.

## Connecting a new board

1. Device page: download the **starter code**, and choose **Connection password**. Let the console make a
   strong one, or choose **Type my own** (10 to 64 characters, a letter and a number, no spaces or quotes). Confirm with
   your own password.
2. The device's password is shown once. Put it into `DEVICE_PASSWORD` in the code, then load the board.
3. Lost it, or a board was stolen: make a new one. The old one stops at once. A board that was connected before
   remembers the old one: choose Tools, Erase All Flash Before Sketch Upload once when you load the code again.

Give each device its own password. Do not send it by email or keep it in a shared list.

## Firmware updates

1. In Arduino IDE raise `FW_VERSION` in the device's starter code, then Sketch, Export Compiled Binary.
2. **Menu, OTA Updates**: choose the type, write the same version, what changed, and upload the `.ino.bin` file
   (up to 3 MB, for plain ESP32 boards). The console checks it before it is saved.
3. "Push" beside a device, or "Push update to all eligible". "Send to devices" in the library lets you choose the devices. For many, use "Try it on some of them first".
4. After approval each device shows Starting, Downloading, Installing, then Updated, or Failed with the reason.

Only devices that reply to commands and are marked for updates can be chosen. Nothing is sent to a device that is
offline; it is marked as failed and can be tried again. Test every new version
on one device on a table first: the starter code compiles for ESP32 (board package 4.0.0) but has not yet been tried on a real board.

## Daily checks

- **Overview:** the devices under "Needs attention", and the Alerts count.
- **Alerts:** acknowledge with a note what you have looked at.
- **Live messages** (menu): what arrived in the last 10 minutes, and messages that were rejected
  (wrong format, unknown device). Useful when a device "is sending but nothing shows".

## Monthly bills

1. In the first days of the month, open Billing and choose last month and a site.
2. Fix anything flagged (meter reset, missing days) by choosing "Bill measured usage" or "Leave out",
   with a short note. Nothing is ever guessed.
3. Make the invoice, check it, and issue it. Issued invoices cannot be changed; void and re-make one
   if needed (Admins only, with a reason).
4. Print or save as PDF from the invoice page.

Before the first bill, fill in Settings → Invoice details and each site's "Bill to" details.

## Audit log

Every sign-in, command, user change, tariff change and invoice action is recorded with who, when
and why. Nobody can edit or delete entries, Admins included. Download it as CSV for any month.

## When something goes wrong

| You see | Do this |
|---|---|
| A device shows Offline | Check its power and network. The console never sends a command to an offline device |
| "Sent, not confirmed" after a command | The firmware does not reply yet (open question 35). Look at the device or its readings to see if it obeyed |
| "No reply" after a command | The device did not answer in 10 seconds. Check it before trying again |
| An alarm email from AWS | Forward it to whoever maintains the console. The subject names the part (for example `kgp-console-prod-ingest-errors`) |
| Every device offline at once | Probably IoT Core or the network, not the devices. Check the alarm emails and tell the maintainer |

**Fire, smoke and gas alerts in this console are an extra view. They do not replace a certified
alarm system.**

## Phone app

The app signs in with the same account and shows what your role may see: overview, devices with search and filters,
map, alerts, approvals and the audit log. ON, OFF, Auto and Reboot ask for a reason and your password, as on the website.
After the first sign-in it offers to unlock with your fingerprint, face or phone PIN (menu More to change it).
Users, reports, settings and firmware updates stay on the website.
