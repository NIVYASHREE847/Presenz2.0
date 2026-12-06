#!/usr/bin/env bash
# Installs or updates Presenz on an Ubuntu server (Oracle Cloud Always Free VM).
# Run it on the server, in the folder you uploaded (it holds presenz-server.tar.gz):
#   sudo bash setup.sh your-name.duckdns.org
# Running it again later updates the code. The database and settings are kept.
set -euo pipefail

DOMAIN="${1:-}"
if [ -z "$DOMAIN" ]; then echo "Usage: sudo bash setup.sh <your-domain, for example presenz-cit.duckdns.org>"; exit 1; fi
if [ "$(id -u)" != 0 ]; then echo "Run it with sudo: sudo bash setup.sh $DOMAIN"; exit 1; fi
HERE="$(cd "$(dirname "$0")" && pwd)"
PKG="$HERE/presenz-server.tar.gz"
if [ ! -f "$PKG" ]; then echo "presenz-server.tar.gz is missing next to setup.sh. Upload the whole folder again."; exit 1; fi

APP=/opt/presenz          # the code (replaced on every update)
DATA=/var/lib/presenz     # database, secrets and backups (never replaced)
ENVF=/etc/presenz/presenz.env

echo "== 1/7 System packages"
export DEBIAN_FRONTEND=noninteractive
echo iptables-persistent iptables-persistent/autosave_v4 boolean true | debconf-set-selections
echo iptables-persistent iptables-persistent/autosave_v6 boolean true | debconf-set-selections
apt-get update -y
apt-get install -y curl ca-certificates gnupg openssl debian-keyring debian-archive-keyring apt-transport-https iptables-persistent

# A small (1 GB) machine gets 2 GB of swap, so the server never runs out of memory
if [ "$(awk '/MemTotal/ {print $2}' /proc/meminfo)" -lt 2000000 ] && [ -z "$(swapon --show)" ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== 2/7 Node.js"
if ! command -v node >/dev/null || ! node -e 'const [a,b]=process.versions.node.split(".").map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)'; then
  curl -fsSL https://deb.nodesource.com/setup_24.x | bash -
  apt-get install -y nodejs
fi
NODE="$(command -v node)"
echo "Node $("$NODE" -v)"

echo "== 3/7 Caddy (https certificates, automatic)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y
  apt-get install -y caddy
fi

echo "== 4/7 Firewall on the machine: open ports 80 and 443"
for port in 80 443; do
  iptables -C INPUT -p tcp --dport "$port" -m state --state NEW -j ACCEPT 2>/dev/null \
    || iptables -I INPUT 1 -p tcp --dport "$port" -m state --state NEW -j ACCEPT
done
netfilter-persistent save

echo "== 5/7 Code and settings"
id presenz >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin presenz
mkdir -p "$DATA" /etc/presenz
chown presenz:presenz "$DATA"
chmod 700 "$DATA"
rm -rf "$APP.new"
mkdir -p "$APP.new"
tar -xzf "$PKG" -C "$APP.new"
rm -f "$APP.new/.env"            # settings live in $ENVF, never in the code folder
chown -R root:root "$APP.new"
chmod -R go-w "$APP.new"
rm -rf "$APP.old"
if [ -d "$APP" ]; then mv "$APP" "$APP.old"; fi
mv "$APP.new" "$APP"

if [ ! -f "$ENVF" ]; then
  if [ -f "$HERE/presenz.env" ]; then
    # the settings from the laptop (.env), without values that only make sense there
    grep -vE '^(PORT|DATA_DIR|TRUST_PROXY)=' "$HERE/presenz.env" | tr -d '\r' > "$ENVF"
  else
    sed -e 's/\r$//' "$APP/.env.example" | grep -vE '^(PORT|DATA_DIR|TRUST_PROXY)=' > "$ENVF"
  fi
  if ! grep -qE '^FACULTY_SIGNUP_CODE=.+' "$ENVF"; then
    CODE="PRZ-$(openssl rand -hex 4 | tr 'a-f' 'A-F')"
    sed -i '/^FACULTY_SIGNUP_CODE=/d' "$ENVF"
    echo "FACULTY_SIGNUP_CODE=$CODE" >> "$ENVF"
    echo "Faculty signup code created: $CODE  (change it in $ENVF)"
  fi
  printf '\n# Set by setup.sh\nPORT=4000\nDATA_DIR=%s\nTRUST_PROXY=true\n' "$DATA" >> "$ENVF"
fi
chown root:presenz "$ENVF"
chmod 640 "$ENVF"

echo "== 6/7 Services"
cat > /etc/systemd/system/presenz.service <<EOF
[Unit]
Description=Presenz attendance server
After=network-online.target
Wants=network-online.target

[Service]
User=presenz
Group=presenz
WorkingDirectory=$APP
EnvironmentFile=$ENVF
ExecStart=$NODE --no-warnings=ExperimentalWarning $APP/server.js
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
	encode zstd gzip
	reverse_proxy 127.0.0.1:4000
}
EOF

# Daily database copy (newest 14 kept in $DATA/backups)
cat > /etc/cron.daily/presenz-backup <<EOF
#!/bin/sh
runuser -u presenz -- env DATA_DIR=$DATA $NODE --no-warnings=ExperimentalWarning $APP/tools/backup.js >/dev/null
EOF
chmod 755 /etc/cron.daily/presenz-backup

# Admin command: sudo presenz status | logs | restart | settings | backup | reset-password ...
cat > /usr/local/bin/presenz <<EOF
#!/bin/sh
set -e
run() { runuser -u presenz -- env DATA_DIR=$DATA $NODE --no-warnings=ExperimentalWarning "\$@"; }
if [ "\$(id -u)" != 0 ]; then echo "Use sudo: sudo presenz \$*"; exit 1; fi
case "\$1" in
  status) systemctl --no-pager status presenz caddy ;;
  logs) journalctl -u presenz -f ;;
  restart) systemctl restart presenz && echo "Restarted." ;;
  settings) "\${EDITOR:-nano}" $ENVF && systemctl restart presenz && echo "Saved and restarted." ;;
  backup)
    run $APP/tools/backup.js
    latest=\$(ls -t $DATA/backups/*.db | head -1)
    who="\${SUDO_USER:-ubuntu}"
    home=\$(getent passwd "\$who" | cut -d: -f6)
    cp "\$latest" "\$home/presenz-latest.db" && chown "\$who" "\$home/presenz-latest.db"
    echo "Copied to \$home/presenz-latest.db" ;;
  reset-password) shift; run $APP/tools/reset-password.js "\$@" ;;
  set-faculty-section) shift; run $APP/tools/set-faculty-section.js "\$@" ;;
  *) echo "Usage: sudo presenz status | logs | restart | settings | backup | reset-password <register no or email> <new password> | set-faculty-section ..." ;;
esac
EOF
chmod 755 /usr/local/bin/presenz

systemctl daemon-reload
systemctl enable presenz caddy >/dev/null 2>&1
systemctl restart presenz
systemctl reload caddy 2>/dev/null || systemctl restart caddy

echo "== 7/7 Check"
for i in $(seq 1 20); do
  if curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1; then break; fi
  sleep 1
done
if curl -fsS http://127.0.0.1:4000/api/health >/dev/null 2>&1; then
  echo "Server is running."
else
  echo "The server did not start. See: sudo journalctl -u presenz -n 50"
  exit 1
fi
rm -rf "$APP.old"
echo
echo "Done. Open https://$DOMAIN/app/ on any phone (the first visit can take a minute while the https certificate is made)."
echo "Admin:    sudo presenz status | logs | restart | settings | backup | reset-password <id> <new password>"
