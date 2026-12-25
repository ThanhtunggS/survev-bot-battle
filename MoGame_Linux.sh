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

exec npm start
