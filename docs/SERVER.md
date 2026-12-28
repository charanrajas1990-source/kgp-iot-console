# The console's own server

The client's scope (section 14) asks for one server in Mumbai that runs the message broker, the data receiver and the
API. This is that server. The website stays on Vercel and the database on Supabase.

```
people  ──https──▶ website (Vercel) ──/api, with a secret──▶ api.…   ┐
people  ──live updates, wss────────────────────────────────▶ api.…   ├─ one server, AWS Mumbai ──▶ database (Supabase)
devices ──encrypted MQTT, port 8883, own password──────────▶ mqtt.…  ┘
```

**Nothing here has been created in AWS yet.** Only `deploy`, `secrets`, `link` and `release` below change anything there, and a
person runs them, after the owner has seen and approved the list that `diff` prints.

`docs/DEPLOY.md` describes the earlier design (AWS IoT Core and Lambda). Use one of the two, not both.

## What is created

One CloudFormation stack, `kgp-console-server`, protected against deletion. All names start with `kgp-console-server`.
Nothing that already exists in the account is touched.

| Part | What |
|---|---|
| Server | 1 × `t4g.small` (2 processors, 2 GB, Amazon Linux 2023), 20 GB encrypted disk, a fixed IP address |
| Network | Its own small network. Open from outside: 443 (HTTPS), 80 (certificate renewal), 8883 (devices, encrypted), and with the setting `plainMqtt` 1883 (devices, **not encrypted**, password still needed; the client asked for it on 28 December 2026). No SSH |
| Files | 1 private S3 bucket: releases, nightly database copies (35 days), and all readings day by day (kept) |
| Copies | The whole server daily, 7 kept |
| Watching | Every minute: API, broker, receiver, database, disk; and the nightly copy. 6 alarms by email |
| Cost | A monthly budget that warns at 80 % and when the forecast goes over |
| Rights | 2 roles: the server (its own settings, its bucket, its measurements), and the daily copies |

On the server, Docker runs three programs that start again by themselves: `kgp-caddy` (HTTPS with free Let's Encrypt
certificates), `kgp-broker`, `kgp-api` (API, receiver and timed jobs).

## Needed before the first deployment

1. An **IAM user** in the client's AWS account, with administrator access and two-step sign-in. The tool refuses the
   root sign-in.
2. Someone who can add two domain settings (type A) for `api.` and `mqtt.`
3. An email address for alarms and a monthly limit in US dollars.

## First deployment

Set `AWS_PROFILE` to the client's profile, and use `pnpm --filter @kgp/infra server <step>`:

1. `init` asks for the domain, website address, alarm email and budget, and saves them in `infra/server.local.json`
   (not in Git). Creates nothing.
2. `diff` prints everything that would be created. Creates nothing. **Show this to the owner.**
3. `deploy` prints the list again, asks, and creates it. Then add the two domain settings it names, and confirm the
   alarm email that AWS sends. Alarms are sent until step 5 is done: that is right, nothing runs yet.
4. `secrets` asks for the database address (invisible; the same one Vercel has) and saves it encrypted in AWS.
   `link` makes the secret between the website and the server and saves it on both sides (at Vercel: `API_BACKEND_SECRET`).
5. When the two names point to the server (`dig +short api.…`), `release` builds, uploads and installs. It waits until
   API, broker, receiver and database are all healthy.
6. `status` shows the alarms and the health of the API.
7. On Vercel add `API_BACKEND_URL` = `https://api.…` (Production) and deploy the website again. Sign in, and look at an
   open screen: live updates must arrive.

Do step 7 before the first device connects: commands are sent by the server, not by Vercel.

**Back to Vercel only:** remove `API_BACKEND_URL` and deploy the website again. Users, devices and history are in the
same database, but devices cannot connect without the server.

## Connecting a device

Device page, **Connection password** (Admin). It is shown once; put it into the device's code. A device can send and
hear only under its own ID. A new password, or archiving the device, ends its connection at once. The device checks the
server's certificate; its clock must be right for that, so it needs internet time first (the starter code does this).

A device without encryption or without a password cannot connect. This is on purpose.

## Updating, and going back

`release` installs the saved (committed) version. If it is not healthy within 5 minutes the server puts the previous
version back by itself and says so. Devices stay connected unless the broker or its settings changed.

To go back on purpose: check out the older commit and run `release` from there.

System updates of the server: `Session Manager` in AWS, then `sudo dnf upgrade --releasever=latest` and
`sudo systemctl restart kgp-caddy kgp-broker kgp-api` (fetches nothing new by itself; `sudo docker pull` the three images
named in `/etc/systemd/system/kgp-*.service` first). Plan this once a month: about a minute without the console.

## When an alarm comes

Session Manager, then:

- `sudo journalctl -u kgp-api -u kgp-broker -u kgp-caddy -n 100` shows the last messages
- `sudo bash /opt/kgp/current/watch.sh --print` shows what works (1) and what does not (0)
- `sudo systemctl restart kgp-api` (or `kgp-broker`, `kgp-caddy`)

All alarms at once usually mean that the server itself is down: look at the instance in EC2.

## Where the database is

`DATABASE=server` in `/etc/kgp/site.env`: PostgreSQL on this server (`kgp-db`), reachable only from the server itself.
Without that line: Supabase. The client's scope names Supabase; the move saves its monthly price.

- `sudo bash /opt/kgp/current/move-database.sh trial` copies Supabase here and compares every record; nothing is switched.
- `… move` does the same with the console stopped, then switches. When anything fails, the console goes back to Supabase.

After the move the old data stays in Supabase but is not updated. Going back later therefore needs a copy the other way.
While the database is here, do not only remove `API_BACKEND_URL` at Vercel: the website would then show the old data.

Room: about 1.4 KB for each reading in the first week and 0.75 KB until it is deleted. 34 devices every 30 seconds need
about 8 GB of the 20 GB disk. The alarm `diskused` comes at 85 %.

## Old readings

The console deletes detailed readings after the keeping period (Settings; 90 days unless changed) so that the database
does not grow for ever. Before that, each finished day is saved in the bucket as `readings/YYYY/MM/YYYY-MM-DD.csv.gz`:
every reading that arrived that day (India time), with the device's ID, both times and all values. It opens in Excel
after unpacking. These files are never deleted automatically. 34 devices every 30 seconds make about 2 MB a day, less than
1 GB a year.

## Restoring

**The database** from a nightly copy, into a new, empty Supabase project (never over the one in use):

1. Download the newest file under `database/` in the bucket.
2. `pg_restore -d "<session address of the new project, port 5432>" --no-owner --schema=public --exit-on-error file.dump`
   (PostgreSQL 17 tools).
3. Run `secrets` with the new address, change `DATABASE_URL` on Vercel, then `release`. Everyone signs in again.

**The database on the server:** stop the console (`systemctl stop kgp-api`), make the database empty
(`docker exec kgp-db psql -U kgp -d postgres -c 'DROP DATABASE kgp WITH (FORCE)' -c 'CREATE DATABASE kgp'`), then
`docker exec -i kgp-db pg_restore -U kgp -d kgp --no-owner --schema=public --exit-on-error < file.dump`, and start
`kgp-api`. Look first whether the present data is really lost: this replaces it.

**The server:** when the database is on it, make a new server from the newest daily copy (EC2, Snapshots), or a new empty
one and restore the newest file from the bucket. Up to a day of readings can be missing; users, devices, settings,
commands and the audit log are copied every hour (`database/small/`).

Practise the database restore once before going live, and then twice a year.

## Tried, and not tried

Tried on a laptop (`pnpm --filter @kgp/api server-check`): the same two programs that go to AWS, with a real PostgreSQL
and 1,000 devices signing in with their own passwords over encryption, one message each every 30 seconds. No reading was
lost; commands were confirmed in under a second; the broker and API were stopped and came back. The nightly copy was
restored into an empty database. The starter code compiles for ESP32.

Not tried, because it needs the real server: Docker and the services, HTTPS certificates, the AWS definition itself,
alarms, automatic going back, the header from Vercel, and a real board.
