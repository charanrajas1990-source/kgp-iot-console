#!/bin/bash
# Every minute: gives the broker a renewed certificate, checks each part from the outside, and reports 1 (works)
# or 0 to CloudWatch. An alarm is sent when a part is at 0, or when nothing is reported at all (server down).
set -uo pipefail
. /etc/kgp/site.env
state=/run/kgp-watch; mkdir -p "$state"

src="/var/lib/kgp/caddy/caddy/certificates/acme-v02.api.letsencrypt.org-directory/$MQTT_HOST/$MQTT_HOST"
dst=/var/lib/kgp/broker-cert
# Only a certificate and key that belong together, and the certificate last: the broker looks at its time.
if [ -s "$src.crt" ] && [ -s "$src.key" ] && ! cmp -s "$src.crt" "$dst/cert.pem" \
  && [ "$(openssl x509 -in "$src.crt" -noout -pubkey)" = "$(openssl pkey -in "$src.key" -pubout)" ]; then
  install -o 1000 -g 1000 -m 0400 "$src.key" "$dst/key.pem" && install -o 1000 -g 1000 -m 0400 "$src.crt" "$dst/cert.pem"
fi

yes() { if "$@" >/dev/null 2>&1; then echo 1; else echo 0; fi; }
health=$(curl -s -m 12 http://127.0.0.1:3100/api/health || true)
part() { yes grep -q "\"$1\":true" <<<"$health"; }
# Through the real address and certificate, as a browser comes in. 503 still means that the API answers.
api=$(yes grep -qE '^(200|503)$' <<<"$(curl -s -o /dev/null -m 12 -w '%{http_code}' --resolve "$API_HOST:443:127.0.0.1" "https://$API_HOST/api/health")")
# The devices' door: encrypted, with a certificate that is valid for this name and for 5 more days.
door=$(yes timeout 12 bash -c "openssl s_client -connect 127.0.0.1:8883 -servername '$MQTT_HOST' -verify_hostname '$MQTT_HOST' -verify_return_error </dev/null 2>/dev/null | openssl x509 -noout -checkend 432000")
broker=$(( door * $(part broker) ))
disk=$(df --output=pcent / | tail -1 | tr -dc 0-9)

# A process that hangs without stopping is started again after 5 minutes of silence.
if [ -z "$health" ]; then n=$(( $(cat "$state/silent" 2>/dev/null || echo 0) + 1 )); else n=0; fi
if [ "$n" -ge 5 ] && systemctl is-active -q kgp-api; then echo "API silent for $n minutes: starting it again"; systemctl restart kgp-api; n=0; fi
echo "$n" > "$state/silent"

m() { printf '{"MetricName":"%s","Value":%s,"Unit":"%s"}' "$1" "$2" "${3:-None}"; }
data="[$(m Api "$api"),$(m Broker "$broker"),$(m Receiver "$(part receiver)"),$(m Database "$(part database)"),$(m DiskUsed "$disk" Percent)]"
[ "${1:-}" = --print ] && { echo "$data"; exit 0; }
aws cloudwatch put-metric-data --region "$REGION" --namespace "$NAMESPACE" --metric-data "$data"
