#!/usr/bin/env bash
# SALJOE Hub on the account server: the shared customer system (src/hub.js),
# the one door messages leave by (src/senders.js), and the licence check-in
# writing through to it (src/appguard.js).
#
# Copy hub.js, hubadminpage.js, senders.js, appguard.js, index.js and this
# script to /tmp, then:
#   bash /tmp/hub-install.sh
#
# It does NOT touch nginx and does NOT turn sending on. See deploy/HUB.md for
# the DNS, the vhost, HTTPS, and the settings that go in /etc/genius/api.env.
set -euo pipefail
SRC=/opt/genius/api/src
STAMP=$(date +%Y%m%d-%H%M%S)
BK=/opt/genius/backup-src-$STAMP-hub
ENVF=/etc/genius/api.env

for f in hub.js hubadminpage.js senders.js appguard.js index.js; do
  [ -f "/tmp/$f" ] || { echo "missing /tmp/$f"; exit 1; }
done
grep -q "hubRoutes" /tmp/index.js || { echo "/tmp/index.js is not the new one (no hubRoutes)"; exit 1; }
grep -q "noteCheckin" /tmp/appguard.js || { echo "/tmp/appguard.js is not the new one (no noteCheckin)"; exit 1; }

echo "1/5 backing up to $BK"
mkdir -p "$BK"
for f in index.js appguard.js hub.js hubadminpage.js senders.js; do
  [ -f "$SRC/$f" ] && cp -a "$SRC/$f" "$BK/" || true
done

echo "2/5 installing the modules"
OWNER=$(stat -c %U "$SRC/index.js"); GROUP=$(stat -c %G "$SRC/index.js")
for f in hub.js hubadminpage.js senders.js appguard.js index.js; do
  node --check "/tmp/$f"
  install -o "$OWNER" -g "$GROUP" -m 644 "/tmp/$f" "$SRC/$f"
done

echo "3/5 checking the settings"
# Nothing is written to api.env here: an API key belongs in your hands, not in a
# script's. This only says what is still missing.
missing=0
for k in HUB_KEY_SACCO HUB_KEY_GENIUS_POS HUB_KEY_GENIUS_PRO HUB_KEY_TALLIX; do
  if ! grep -qs "^$k=.\+" "$ENVF" || grep -qs "^$k=CHANGE_ME" "$ENVF"; then
    echo "   ! $k is not set — that product cannot register until it is"
    missing=1
  fi
done
if grep -qs "^HUB_DRY_RUN=0" "$ENVF"; then
  echo "   ! HUB_DRY_RUN is 0 — this server CAN send real messages to real customers"
else
  echo "   HUB_DRY_RUN is on (or unset, which means on): nothing will be sent"
fi
[ "$missing" = 1 ] && echo "   generate each key with: openssl rand -hex 32"

echo "4/5 restarting the API"
systemctl restart genius-api
sleep 4

echo "5/5 checking it answers"
PORT=$(grep -h '^PORT=' "$ENVF" 2>/dev/null | cut -d= -f2 || true); PORT=${PORT:-8080}
if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 || curl -fsS https://api.saljoe.tech/health >/dev/null; then
  echo "API is up."
else
  echo "API did NOT come up. Put the backup back:"
  echo "  cp -a $BK/*.js $SRC/ && systemctl restart genius-api"
  echo "  journalctl -u genius-api -n 50 --no-pager"
  exit 1
fi

cat <<'NOTE'

Installed. The hub's tables are created on its first request, as with every
other module here, so there is no migration to run.

Still to do by hand (deploy/HUB.md has the detail):
  · an A record for hub.saljoe.tech pointing at this box
  · the nginx vhost, then: nginx -t && systemctl reload nginx
  · certbot --nginx -d hub.saljoe.tech
  · the HUB_* and sender settings in /etc/genius/api.env

Sending stays off until you set HUB_DRY_RUN=0 deliberately.
NOTE
