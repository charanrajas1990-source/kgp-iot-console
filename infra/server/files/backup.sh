#!/bin/bash
# Two things each night: a copy of the whole database, and the day's readings as a file that is kept.
# 1. The database copy: encrypted in the backup bucket and kept for 35 days. Sign-in sessions and other
# short-lived records are left out. 
# 2. The readings of each finished day (India time), readings/YYYY/MM/YYYY-MM-DD.csv.gz. The console deletes detailed readings
#    after the keeping period (never under 7 days); these files stay. Nights that failed are caught up, up to 6 days back.
# The alarm "backup" is sent when a day passes without both.
set -euo pipefail
. /etc/kgp/site.env
umask 077
work=$(mktemp -d /var/lib/kgp/backup-XXXXXX); trap 'rm -rf "$work"' EXIT; chown 1000:1000 "$work"
# The pooler's session port (5432): a copy needs one steady connection. The address goes in by file, not on the command line.
docker run --rm --network host --user 1000:1000 --env-file /etc/kgp/server.env -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/app/supabase-ca.pem \
  -v /opt/kgp/current:/app:ro -v "$work:/out" public.ecr.aws/docker/library/postgres:17-alpine sh /app/dump.sh /out/db.dump "${1:-}"
name="database/${1:+$1/}$(date -u +%Y/%m/kgp-console-%Y%m%dT%H%M%SZ).dump"
aws s3 cp --region "$REGION" --only-show-errors "$work/db.dump" "s3://$BUCKET/$name"
size=$(stat -c %s "$work/db.dump")
[ "$(aws s3api head-object --region "$REGION" --bucket "$BUCKET" --key "$name" --query ContentLength --output text)" = "$size" ]
# The hourly copy (backup.sh small) ends here.
if [ "${1:-}" = small ]; then echo "hourly copy ready: $name ($size bytes)"; exit 0; fi
for back in 6 5 4 3 2 1; do
  day=$(TZ=Asia/Kolkata date -d "$back day ago" +%F)
  key="readings/${day:0:4}/${day:5:2}/$day.csv.gz"
  [ -z "$(aws s3api list-objects-v2 --region "$REGION" --bucket "$BUCKET" --prefix "$key" --query 'Contents[].Key' --output text | grep -v None || true)" ] || continue
  docker run --rm --network host --user 1000:1000 --env-file /etc/kgp/server.env -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/app/supabase-ca.pem \
    -v /opt/kgp/current:/app:ro -v "$work:/out" public.ecr.aws/docker/library/postgres:17-alpine sh /app/readings.sh "$day" /out/day.csv.gz
  aws s3 cp --region "$REGION" --only-show-errors "$work/day.csv.gz" "s3://$BUCKET/$key"
done
aws cloudwatch put-metric-data --region "$REGION" --namespace "$NAMESPACE" --metric-data "[{\"MetricName\":\"Backup\",\"Value\":1}]"
echo "backup ready: $name ($size bytes)"
