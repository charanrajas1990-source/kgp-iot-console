#!/bin/sh
# Writes the console's part of the database to one file and checks that the file can be read back. Everything that is
# needed to restore it is inside: tables, counters, and the rule that keeps the audit log unchangeable.
set -eu
url=$(printf %s "$DATABASE_URL" | sed 's/\.pooler\.supabase\.com:6543/.pooler.supabase.com:5432/')
p=kgp-console-prod-
pg_dump -d "$url" --format=custom --no-owner --no-privileges --schema=public --exclude-table-data="public.\"${p}ephemeral\"" -f "$1"
list=$(pg_restore --list "$1")
for t in main telemetry summaries audit; do
  printf '%s\n' "$list" | grep -q "TABLE DATA public ${p}$t " || { echo "The copy has no table $t" >&2; exit 1; }
done
printf '%s\n' "$list" | grep -q "FUNCTION public ${p}audit_keep" || { echo "The copy has no audit protection" >&2; exit 1; }
