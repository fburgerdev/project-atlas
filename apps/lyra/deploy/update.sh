#!/bin/sh
# Keeps app-music-ai on the Pi up to date with GitHub (run every 10 minutes by
# app-music-ai-update.timer). Pulls, installs dependencies if they changed, restarts,
# checks the app came back, and goes back to the old version if it did not.
set -u
cd "$(dirname "$0")/.." || exit 1
node server/launch.js || exit 1
PORT="${PORT:-4800}"
STATE="${XDG_STATE_HOME:-$HOME/.local/state}/app-music-ai-update"
mkdir -p "$STATE"
say() { echo "$(date '+%Y-%m-%d %H:%M:%S')  $*" | tee -a "$STATE/update.log"; }
healthy() { curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/health" 2>/dev/null | grep -q '"ok":true'; }

git fetch -q origin main || { say "could not reach GitHub"; exit 0; }
OLD="$(git rev-parse HEAD)"
NEW="$(git rev-parse origin/main)"
[ "$OLD" = "$NEW" ] && exit 0
git merge-base --is-ancestor "$NEW" HEAD && exit 0
[ "$(cat "$STATE/bad" 2>/dev/null)" = "$NEW" ] && exit 0

# project-atlas holds all apps: a commit that changes nothing in apps/lyra is taken without a restart.
if git diff --quiet "$OLD" "$NEW" -- .; then
  git merge -q --ff-only origin/main && say "took ${NEW%"${NEW#???????}"} without a restart: nothing in apps/lyra changed"
  exit 0
fi

# Do not cut off a playlist that is being made; try again at the next run.
if curl -fsS --max-time 5 "http://127.0.0.1:$PORT/api/status" 2>/dev/null | grep -q '"running":true'; then
  say "new version waiting: a playlist is being made"
  exit 0
fi

say "updating ${OLD%"${OLD#???????}"} -> ${NEW%"${NEW#???????}"}"
git merge -q --ff-only origin/main || { say "could not fast-forward"; echo "$NEW" > "$STATE/bad"; exit 1; }
if ! git diff --quiet "$OLD" "$NEW" -- package-lock.json; then
  npm ci --omit=dev --no-audit --no-fund >> "$STATE/update.log" 2>&1 || say "npm ci failed"
fi
systemctl --user restart app-music-ai
i=0
while [ $i -lt 12 ]; do sleep 5; healthy && { say "running ${NEW%"${NEW#???????}"}"; exit 0; }; i=$((i + 1)); done
say "the new version did not start; going back"
echo "$NEW" > "$STATE/bad"
git reset -q --hard "$OLD"
npm ci --omit=dev --no-audit --no-fund >> "$STATE/update.log" 2>&1
systemctl --user restart app-music-ai
exit 1
