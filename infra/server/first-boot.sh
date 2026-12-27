#!/bin/bash
# Runs once on a new server (EC2 user data). The part above it, written by the AWS definition, makes /etc/kgp/site.env.
set -euxo pipefail
dnf install -y docker
systemctl enable --now docker
# 2 GB of swap: a short peak then slows the server down instead of stopping it.
if [ ! -f /swap ]; then dd if=/dev/zero of=/swap bs=1M count=2048 status=none; chmod 600 /swap; mkswap /swap; echo '/swap none swap sw 0 0' >> /etc/fstab; swapon -a; fi
mkdir -p /etc/systemd/journald.conf.d && printf '[Journal]\nSystemMaxUse=1G\nMaxRetentionSec=30day\n' > /etc/systemd/journald.conf.d/kgp.conf && systemctl restart systemd-journald
install -d -m 0711 /opt/kgp
cat > /usr/local/sbin/kgp-release <<'X'
#!/bin/bash
# Fetches the newest release and puts it into use.
set -euo pipefail
exec 9>/run/kgp-release.lock; flock -n 9 || { echo "Another release is being installed." >&2; exit 1; }
. /etc/kgp/site.env
if ! aws s3api head-object --region "$REGION" --bucket "$BUCKET" --key release/server.tgz >/dev/null 2>&1; then echo "No release has been uploaded yet."; exit 0; fi
dir=$(mktemp -d /opt/kgp/release-XXXXXX)
aws s3 cp --region "$REGION" --only-show-errors "s3://$BUCKET/release/server.tgz" - | tar xz -C "$dir"
bash "$dir/install.sh"
# Keeps this release and the two before it.
ls -dt /opt/kgp/release-*/ | tail -n +4 | xargs -r rm -rf
X
chmod 0755 /usr/local/sbin/kgp-release
for i in 1 2 3; do /usr/local/sbin/kgp-release && break || sleep 30; done
