#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if [ -d "$HOME/.local/node-v22/bin" ]; then
  export PATH="$HOME/.local/node-v22/bin:$PATH"
fi

if [ ! -d "node_modules" ]; then
  echo "[Survev Bot Battle] Đang cài đặt thư viện lần đầu..."
  npm install
fi

EXTRA_FLAGS=()
SANDBOX_BIN="./node_modules/electron/dist/chrome-sandbox"
USERNS_RESTRICT="$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)"
if [ "${ELECTRON_NO_SANDBOX:-0}" = "1" ] || [ "$USERNS_RESTRICT" = "1" ]; then
  EXTRA_FLAGS+=(--no-sandbox)
elif [ -e "$SANDBOX_BIN" ] && { [ ! -u "$SANDBOX_BIN" ] || [ "$(stat -c '%u' "$SANDBOX_BIN" 2>/dev/null || echo 1)" != "0" ]; }; then
  EXTRA_FLAGS+=(--no-sandbox)
fi

exec ./node_modules/.bin/electron . "${EXTRA_FLAGS[@]}" "$@"
