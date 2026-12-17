#!/bin/sh
# Sets app-music-ai up on the Raspberry Pi, once: the service, the 06:00 playlist timer,
# the hourly "recently played" poll, a timer that keeps it up to date with GitHub, and an
# https address on the tailnet (Spotify only accepts https redirect addresses).
#
#   git clone https://github.com/fburgerdev/project-atlas ~/project-atlas && ~/project-atlas/apps/lyra/deploy/install.sh
# (the app lives in apps/lyra of project-atlas since 06-12-2026; the services keep the name app-music-ai)
set -eu
APP="$(cd "$(dirname "$0")/.." && pwd)"
node "$APP/server/launch.js" || exit 1
DATA="${XDG_DATA_HOME:-$HOME/.local/share}/app-music-ai"
CONF="$HOME/.config/app-music-ai"
PORT="${PORT:-4800}"
HTTPS_PORT="${HTTPS_PORT:-9443}"
HOSTNAME_TS="$(tailscale status --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))')"
PUBLIC_URL="https://$HOSTNAME_TS:$HTTPS_PORT"
UNITS="$HOME/.config/systemd/user"
mkdir -p "$DATA" "$CONF" "$UNITS"
# Optional host-specific receiver settings live in $CONF/playback.env (see README).

cd "$APP" && npm ci --omit=dev --no-audit --no-fund

cat > "$UNITS/app-music-ai.service" <<UNIT
[Unit]
Description=Music AI (app-music-ai)
After=network-online.target

[Service]
WorkingDirectory=$APP
Environment=PORT=$PORT
Environment=HOST=127.0.0.1
Environment=MUSIC_DATA=$DATA
Environment=MUSIC_PUBLIC_URL=$PUBLIC_URL
Environment=MUSIC_ANTHROPIC_KEY_FILE=$CONF/anthropic.key
ExecStart=/usr/bin/node server/index.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
UNIT

cat > "$UNITS/app-music-ai-daily.service" <<UNIT
[Unit]
Description=Make today's Discovery playlist

[Service]
Type=oneshot
ExecStart=/usr/bin/curl -fsS --max-time 1200 -X POST "http://127.0.0.1:$PORT/api/daily?wait=1"
UNIT

cat > "$UNITS/app-music-ai-daily.timer" <<UNIT
[Unit]
Description=Discovery playlist every morning at 6

[Timer]
OnCalendar=*-*-* 06:00:00
Persistent=true

[Install]
WantedBy=timers.target
UNIT

cat > "$UNITS/app-music-ai-plays.service" <<UNIT
[Unit]
Description=Read Spotify's recently played (it keeps only the last 50)

[Service]
Type=oneshot
ExecStart=/usr/bin/curl -fsS --max-time 120 -X POST "http://127.0.0.1:$PORT/api/plays"
UNIT

cat > "$UNITS/app-music-ai-plays.timer" <<UNIT
[Unit]
Description=Hourly poll of recently played

[Timer]
OnCalendar=hourly
RandomizedDelaySec=300

[Install]
WantedBy=timers.target
UNIT

cat > "$UNITS/app-music-ai-update.service" <<UNIT
[Unit]
Description=Update app-music-ai from GitHub

[Service]
Type=oneshot
ExecStart=$APP/deploy/update.sh
UNIT

cat > "$UNITS/app-music-ai-update.timer" <<UNIT
[Unit]
Description=Check GitHub for a new version of app-music-ai

[Timer]
OnBootSec=3min
OnUnitActiveSec=10min

[Install]
WantedBy=timers.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now app-music-ai.service app-music-ai-daily.timer app-music-ai-plays.timer app-music-ai-update.timer
sudo tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:$PORT"
echo "Music AI: $PUBLIC_URL"
