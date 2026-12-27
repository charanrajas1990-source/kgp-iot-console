#!/bin/bash
# Moves the database from Supabase to this server.
#   move-database.sh trial   copies and compares; the console keeps using Supabase
#   move-database.sh move    stops the console, copies, compares, and switches. Any failure: back to Supabase.
# Supabase is only read, never changed.
set -euo pipefail
mode=${1:-}; [ "$mode" = trial ] || [ "$mode" = move ] || { echo "trial or move?" >&2; exit 1; }
. /etc/kgp/site.env
# This script empties the database on this server first, so never when it is the one in use.
[ "${DATABASE:-}" != server ] || { echo "The console already uses the database on this server." >&2; exit 1; }
grep -q '^DATABASE_URL=.*supabase\.com' /etc/kgp/server.env || { echo "The console does not use Supabase now." >&2; exit 1; }
here=$(readlink -f /opt/kgp/current); [ -s "$here/install.sh" ] || exit 1; img=public.ecr.aws/docker/library/postgres:17-alpine
umask 077
work=$(mktemp -d /var/lib/kgp/move-XXXXXX); chown 1000:1000 "$work"
back() {
  code=$?; rm -rf "$work"
  if [ $code -ne 0 ]; then
    echo "Not moved. The console uses Supabase as before." >&2
    sed -i '/^DATABASE=server$/d' /etc/kgp/site.env
    if [ "$mode" = move ]; then bash $here/install.sh || systemctl restart kgp-api; fi
  fi
}
trap back EXIT
supabase() { docker run --rm --network host --user 1000:1000 --env-file /etc/kgp/server.env -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/app/supabase-ca.pem -v $here:/app:ro -v "$work:/out" $img "$@"; }

systemctl start kgp-db
for _ in $(seq 1 60); do docker exec kgp-db pg_isready -q -h 127.0.0.1 -U kgp -d kgp 2>/dev/null && ok=1 && break; sleep 1; done
[ "${ok:-}" = 1 ] || { journalctl -u kgp-db -n 20 -o cat --no-pager >&2; exit 1; }
[ "$mode" = trial ] || systemctl stop kgp-api
supabase sh /app/dump.sh /out/db.dump
docker exec kgp-db psql -U kgp -d postgres -X -q -v ON_ERROR_STOP=1 -c 'DROP DATABASE IF EXISTS kgp WITH (FORCE)' -c 'CREATE DATABASE kgp'
docker exec -i kgp-db pg_restore -U kgp -d kgp --no-owner --schema=public --exit-on-error < "$work/db.dump"
docker exec kgp-db psql -U kgp -d kgp -X -q -c ANALYZE
supabase sh -c 'psql "$(printf %s "$DATABASE_URL" | sed "s/\.pooler\.supabase\.com:6543/.pooler.supabase.com:5432/")" -X -q -A -t -v ON_ERROR_STOP=1 -f /app/compare.sql' > "$work/a"
docker exec -i kgp-db psql -U kgp -d kgp -X -q -A -t -v ON_ERROR_STOP=1 < $here/compare.sql > "$work/b"
cut -d'|' -f1,2 "$work/b" | sed 's/|/: /; s/$/ records/'
[ "$(wc -l < "$work/a")" = 4 ] && cmp "$work/a" "$work/b" || { echo "The two databases are not the same." >&2; exit 1; }
echo "Every record is the same in both."
if [ "$mode" = trial ]; then echo "Trial only: the console still uses Supabase."; systemctl stop kgp-db; exit 0; fi
echo DATABASE=server >> /etc/kgp/site.env
bash $here/install.sh
systemctl start kgp-backup.service || echo "The first copy to S3 failed; the alarm will tell if tonight's fails too." >&2
echo "Moved. The console uses the database on this server."
