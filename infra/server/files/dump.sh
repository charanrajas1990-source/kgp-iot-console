#!/bin/sh
# Writes the console's part of the database to one file and checks that the file can be read back. Everything that is
# needed to restore it is inside: tables, counters, and the rule that keeps the audit log unchangeable.
# "small" as the second word leaves the contents of the two big tables (readings, summaries) out.
set -eu
url=$(printf %s "$DATABASE_URL" | sed 's/\.pooler\.supabase\.com:6543/.pooler.supabase.com:5432/')
p=kgp-console-prod-
tables='main telemetry summaries audit'; skip=''
if [ "${2:-}" = small ]; then tables='main audit'; skip="--exclude-table-data=public.\"${p}telemetry\" --exclude-table-data=public.\"${p}summaries\""; fi
# shellcheck disable=SC2086
pg_dump -d "$url" --format=custom --no-owner --no-privileges --schema=public --exclude-table-data="public.\"${p}ephemeral\"" $skip -f "$1"
list=$(pg_restore --list "$1")
for t in $tables; do
  printf '%s\n' "$list" | grep -q "TABLE DATA public ${p}$t " || { echo "The copy has no table $t" >&2; exit 1; }
done
printf '%s\n' "$list" | grep -q "FUNCTION public ${p}audit_keep" || { echo "The copy has no audit protection" >&2; exit 1; }
