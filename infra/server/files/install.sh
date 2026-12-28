#!/bin/bash
# Puts one release into use. Run by kgp-release from the unpacked release folder. If the new version does not become
# healthy, the previous one is put back.
set -euo pipefail
# The real folder (-P): started through /opt/kgp/current, that link would otherwise be made to point to itself.
new=$(cd "$(dirname "$0")" && pwd -P)
case "$new" in */current) echo "Not a release folder: $new" >&2; exit 1;; esac
. /etc/kgp/site.env
umask 077
mkdir -p /var/lib/kgp/caddy
install -d -o 1000 -g 1000 -m 0700 /var/lib/kgp/broker-cert
[ -s /etc/kgp/broker-password ] || head -c 36 /dev/urandom | base64 | tr -d '\n=+/' > /etc/kgp/broker-password

# The database on this server: its folder and password. The number 70 is the user "postgres" inside the program.
install -d -o 70 -g 70 -m 0700 /var/lib/kgp/db
[ -s /etc/kgp/db-password ] || head -c 36 /dev/urandom | base64 | tr -d '\n=+/' > /etc/kgp/db-password
chown 70:70 /etc/kgp/db-password; chmod 0400 /etc/kgp/db-password

secret() { aws ssm get-parameter --region "$REGION" --with-decryption --name "$PARAMS/$1" --query Parameter.Value --output text; }
verify=$(secret ORIGIN_VERIFY)
# DATABASE=server in site.env: the database on this server. Otherwise Supabase.
if [ "${DATABASE:-}" = server ]; then db="postgresql://kgp:$(cat /etc/kgp/db-password)@127.0.0.1:5432/kgp?sslmode=disable"; else db=$(secret DATABASE_URL); fi
cat > /etc/kgp/server.env.new <<X
APP_ENV=production
HOSTING=server
DATABASE_URL=$db
DATABASE_POOL=10
DDB_TABLE_PREFIX=kgp-console-prod-
WEB_ORIGIN=$WEB_ORIGIN
EXTRA_WEB_ORIGINS=${EXTRA_WEB_ORIGINS:-}
API_ORIGIN=https://$API_HOST
PUBLIC_WS_URL=wss://$API_HOST/api/ws
ORIGIN_VERIFY=$verify
MQTT_URL=mqtt://127.0.0.1:1884
BROKER_PLAIN_PORT=1884
BROKER_OPEN_PORT=1883
STARTER_MQTT_HOST=$MQTT_HOST
BROKER_SERVER_PASSWORD=$(cat /etc/kgp/broker-password)
BROKER_CERT_FILE=/cert/cert.pem
BROKER_KEY_FILE=/cert/key.pem
X
settings=same; cmp -s /etc/kgp/server.env.new /etc/kgp/server.env || settings=changed
mv /etc/kgp/server.env.new /etc/kgp/server.env

old=$(readlink -f /opt/kgp/current 2>/dev/null || true)
differs() { [ -z "$old" ] || ! cmp -s "$old/$1" "$new/$1"; }
use() { # folder
  ln -sfn "$1" /opt/kgp/current.new && mv -T /opt/kgp/current.new /opt/kgp/current
  cp "$1"/kgp-*.service "$1"/kgp-*.timer /etc/systemd/system/
  systemctl daemon-reload
}
chmod -R a+rX "$new"
chmod a+x /opt/kgp
use "$new"
systemctl enable -q kgp-caddy kgp-broker kgp-api kgp-watch.timer kgp-backup.timer kgp-backup-small.timer
if [ "${DATABASE:-}" = server ]; then
  systemctl enable -q kgp-db
  if [ -n "$old" ] && [ -e "$old/kgp-db.service" ] && differs kgp-db.service; then systemctl restart kgp-db; else systemctl start kgp-db; fi
else systemctl disable -q kgp-db 2>/dev/null || true; fi
# Devices stay connected unless the broker itself changed.
if [ $settings = changed ] || differs Caddyfile || differs kgp-caddy.service; then systemctl restart kgp-caddy; else systemctl start kgp-caddy; fi
if [ $settings = changed ] || differs broker.mjs || differs kgp-broker.service; then systemctl restart kgp-broker; else systemctl start kgp-broker; fi
systemctl restart kgp-api
systemctl start kgp-watch.timer kgp-backup.timer kgp-backup-small.timer

healthy() { curl -s -m 5 http://127.0.0.1:3100/api/health | grep -q '"ok":true'; }
for _ in $(seq 1 60); do
  if healthy; then echo "Release $(cat "$new/VERSION") is in use."; [ -n "$old" ] || systemctl start --no-block kgp-backup.service; exit 0; fi
  systemctl start kgp-watch.service || true   # on a new server: hands the first certificate to the broker
  sleep 5
done
echo "The new version did not become healthy in 5 minutes." >&2
journalctl -u kgp-db -u kgp-api -u kgp-broker -u kgp-caddy -n 40 --no-pager -o cat >&2 || true
if [ -n "$old" ] && [ "$old" != "$new" ]; then
  use "$old"; systemctl restart kgp-caddy kgp-broker kgp-api
  echo "The previous version $(cat "$old/VERSION") was put back." >&2
fi
exit 1
