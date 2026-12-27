#!/bin/bash
# A copy of the database each night, encrypted in the backup bucket and kept for 35 days. Sign-in sessions and other
# short-lived records are left out. The alarm "backup" is sent when a day passes without a good copy.
set -euo pipefail
. /etc/kgp/site.env
umask 077
work=$(mktemp -d /var/lib/kgp/backup-XXXXXX); trap 'rm -rf "$work"' EXIT; chown 1000:1000 "$work"
# The pooler's session port (5432): a copy needs one steady connection. The address goes in by file, not on the command line.
docker run --rm --network host --user 1000:1000 --env-file /etc/kgp/server.env -e PGSSLMODE=verify-full -e PGSSLROOTCERT=/app/supabase-ca.pem \
  -v /opt/kgp/current:/app:ro -v "$work:/out" public.ecr.aws/docker/library/postgres:17-alpine sh /app/dump.sh /out/db.dump
name="database/$(date -u +%Y/%m/kgp-console-%Y%m%dT%H%M%SZ).dump"
aws s3 cp --region "$REGION" --only-show-errors "$work/db.dump" "s3://$BUCKET/$name"
size=$(stat -c %s "$work/db.dump")
[ "$(aws s3api head-object --region "$REGION" --bucket "$BUCKET" --key "$name" --query ContentLength --output text)" = "$size" ]
aws cloudwatch put-metric-data --region "$REGION" --namespace "$NAMESPACE" --metric-data "[{\"MetricName\":\"Backup\",\"Value\":1}]"
echo "backup ready: $name ($size bytes)"
