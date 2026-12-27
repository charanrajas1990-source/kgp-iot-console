# PostgreSQL (Supabase)

With `DATABASE_URL` set, the console keeps everything in PostgreSQL. The tables are the five described in
`DATA_MODEL.md`. A record is one row: its keys are indexed columns and the rest is JSON (`data`), so a new
device type needs a new profile, not a database change.

## Try it on this computer

```bash
pnpm --filter @kgp/local-infra postgres     # a real PostgreSQL on 127.0.0.1:5432, no Docker
```

Then in `.env` set `DATABASE_URL` as shown in `.env.example`, and leave `DDB_ENDPOINT` out.

## Set up on Supabase

`pnpm live-setup` does it (README, "The real console on Vercel and Supabase"). By hand:

1. The project must be in the Mumbai region (`ap-south-1`).
2. Put the connection string in the server's secret store as `DATABASE_URL`, never in a file under Git. Vercel needs
   the transaction pooler (port 6543). Away from this computer the connection is always encrypted and the
   certificate is always checked; Supabase's own certificates are built in.
3. `pnpm --filter @kgp/api db-setup` prints the SQL to read first. Add `--apply` to run it. In production
   the server never changes tables by itself.

Both the direct connection and the transaction pooler work: no write needs a long transaction.

## What the database itself protects

- **Audit records** can be added and read. A trigger refuses to change, delete or empty them, also for the
  server's own sign-in. (The owner of the database could still remove the trigger; keep that sign-in private.)
- **Row security** is on for every table with no rule for anyone, so Supabase's public web interface, and any
  other database user, sees no rows. Only the server's sign-in, which owns the tables, reaches the data.
- **Who may do what** (Admin, Operator, Worker, Vendor, locations) is checked by the server on every request,
  not by the database.

Expired readings and sessions are removed every 10 minutes by the server (on Vercel: while the console is used).

## Load test

`pnpm --filter @kgp/api load-test` starts its own broker, database and server on this computer, with 2 ms added
each way to the database. It fails if any reading is lost, any request or command fails, a live value takes over
5 s (95%), or a screen's data takes over 3 s (95%).

Result on 27 December 2026 (a laptop, Apple M4; the real server will differ and must be tested again before
going live):

| What | Result |
|---|---|
| Readings, 33 a second for 5 minutes | 10,000 sent, 10,000 stored |
| From device to an open screen | half within 0.5 s, 95% within 1.0 s |
| Data for the main screens, 20 people | 95% within 0.05 s; 5,180 requests, none failed |
| Commands confirmed by the device | 217 of 217, 95% within 0.25 s |
| All 1,000 devices in the same moment | all stored in 1.5 s, on screens within 3.2 s |
