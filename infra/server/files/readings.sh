#!/bin/sh
# Writes all readings that arrived on one day (India time) to a compressed CSV file, and checks that it is complete.
#   readings.sh 2026-12-27 /out/file.csv.gz
set -eu
day=$1; out=$2
case "$day" in [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) ;; *) echo "Not a day: $day" >&2; exit 1;; esac
url=$(printf %s "$DATABASE_URL" | sed 's/\.pooler\.supabase\.com:6543/.pooler.supabase.com:5432/')
p=kgp-console-prod-
psql "$url" -X -q -v ON_ERROR_STOP=1 -v day="$day" -v tel="${p}telemetry" -v main="${p}main" > "$out.csv" <<'SQL'
SET statement_timeout = 0;
SET timezone = 'UTC';
SELECT to_char(((:'day')::date)::timestamp - interval '330 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') AS a,
       to_char(((:'day')::date + 1)::timestamp - interval '330 minutes', 'YYYY-MM-DD"T"HH24:MI:SS') AS b \gset
CREATE TEMP TABLE one_day AS
  SELECT t.data->>'receivedAt' AS received_at, t.data->>'at' AS reading_time, d.data->>'slug' AS device, t.data->>'deviceId' AS device_key, t.data->'values' AS "values"
  FROM public.:"tel" t LEFT JOIN public.:"main" d ON d.pk = 'DEV#' || (t.data->>'deviceId') AND d.sk = 'META'
  WHERE t.sk LIKE 'T#%' AND t.data->>'receivedAt' COLLATE "C" >= :'a' AND t.data->>'receivedAt' COLLATE "C" < :'b';
COPY (SELECT * FROM one_day ORDER BY received_at, device_key) TO STDOUT WITH (FORMAT csv, HEADER);
SELECT 'rows=' || count(*) FROM one_day \g (format=unaligned tuples_only=on)
SQL
said=$(tail -n 1 "$out.csv"); sed -i.x '$d' "$out.csv"; rm -f "$out.csv.x"
have=$(($(wc -l < "$out.csv") - 1))
[ "$said" = "rows=$have" ] || { echo "The file for $day is not complete ($said, $have lines)" >&2; exit 1; }
gzip -9 -c "$out.csv" > "$out"; rm -f "$out.csv"; gzip -t "$out"
echo "$have readings of $day"
