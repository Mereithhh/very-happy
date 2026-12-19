#!/usr/bin/env bash
# Developer smoke, isolated from the real daemon, account, and Chrome profiles.
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${CHROME_BIN:?Set CHROME_BIN to a Chrome for Testing or Chromium executable}"
test -x "$CHROME_BIN"
test -f packages/browser-extension/dist/manifest.json
work=$(mktemp -d "${TMPDIR:-/tmp}/vh-browser.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export HAPPY_HOME_DIR="$work/home" VH_TMP_PROFILE="$work/profile" VH_CHROME_PATH="$work/launch"
unset VH_CHROME_PROFILE VH_TEAM_SCOPE_FILE VH_ORG_ID VH_ORG_DELEGATED VH_ORG_ROOM_ID VH_ORG_READONLY
cat > "$VH_CHROME_PATH" <<'LAUNCH'
#!/bin/sh
exec "$CHROME_BIN" --user-data-dir="$VH_TMP_PROFILE" "$@"
LAUNCH
chmod 700 "$VH_CHROME_PATH"
pnpm -C packages/happy-cli exec tsx ../browser-extension/smoke.mts
