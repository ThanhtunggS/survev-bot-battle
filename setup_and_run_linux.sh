#!/usr/bin/env bash
set -euo pipefail

# One-command installer & launcher for Survev Bot Battle (Electron Desktop Client)
# Supports Ubuntu 20.04 / 22.04 / 24.04 / 26.04, Debian 12/13 (x86_64 & ARM64)

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

INSTALL_ONLY=0
PASS_ARGS=()
for arg in "$@"; do
  if [ "$arg" = "--install-only" ]; then
    INSTALL_ONLY=1
  else
    PASS_ARGS+=("$arg")
  fi
done

echo "=== [Survev Bot Battle] Kiểm tra & Cài đặt môi trường Linux ==="

# 1. Install base tools + Electron runtime shared libraries (handles Ubuntu 24/26 t64 package names)
pick_pkg() {
  local primary="$1"
  local fallback="${2:-}"
  if apt-cache show "$primary" >/dev/null 2>&1; then
    echo "$primary"
  elif [ -n "$fallback" ] && apt-cache show "$fallback" >/dev/null 2>&1; then
    echo "$fallback"
  fi
}

install_linux_deps() {
  if ! command -v apt-get >/dev/null 2>&1; then
    return 0
  fi

  local candidates=(
    "curl"
    "git"
    "xz-utils"
    "ca-certificates"
    "libnss3"
    "libdrm2"
    "libxkbcommon0"
    "libxcomposite1"
    "libxdamage1"
    "libxfixes3"
    "libxrandr2"
    "libgbm1"
    "libxss1"
    "libxshmfence1"
  )
  local t64_pairs=(
    "libglib2.0-0t64:libglib2.0-0"
    "libgtk-3-0t64:libgtk-3-0"
    "libatk1.0-0t64:libatk1.0-0"
    "libatk-bridge2.0-0t64:libatk-bridge2.0-0"
    "libcups2t64:libcups2"
    "libasound2t64:libasound2"
  )
  for pair in "${t64_pairs[@]}"; do
    local picked
    picked="$(pick_pkg "${pair%%:*}" "${pair##*:}")"
    [ -n "$picked" ] && candidates+=("$picked")
  done

  local missing=()
  for pkg in "${candidates[@]}"; do
    if ! dpkg -s "$pkg" >/dev/null 2>&1; then
      missing+=("$pkg")
    fi
  done

  if [ ${#missing[@]} -eq 0 ]; then
    echo "[1/3] Thư viện hệ thống & Electron: đầy đủ."
    return 0
  fi

  echo "[1/3] Đang cài đặt thư viện hệ thống còn thiếu: ${missing[*]}..."
  if [ "$(id -u)" -eq 0 ]; then
    apt-get update -y && apt-get install -y "${missing[@]}"
  elif command -v sudo >/dev/null 2>&1; then
    sudo apt-get update -y && sudo apt-get install -y "${missing[@]}"
  else
    echo "Cảnh báo: Không có sudo/root để cài ${missing[*]}. Nếu app không mở được, hãy cài các gói trên bằng quyền root."
  fi
}
install_linux_deps

# 2. Ensure Node.js >= 22.0 (auto-install official Node 22 LTS into ~/.local/node-v22 for x64 / arm64)
if [ -d "$HOME/.local/node-v22/bin" ]; then
  export PATH="$HOME/.local/node-v22/bin:$PATH"
fi

node_ok() {
  command -v node >/dev/null 2>&1 || return 1
  local ver major
  ver="$(node -v | sed 's/^v//')"
  major="${ver%%.*}"
  [ "$major" -ge 22 ]
}

if ! node_ok; then
  ARCH_RAW="$(uname -m)"
  case "$ARCH_RAW" in
    x86_64|amd64) NODE_ARCH="x64" ;;
    aarch64|arm64) NODE_ARCH="arm64" ;;
    *) echo "Lỗi: Kiến trúc CPU không hỗ trợ: $ARCH_RAW"; exit 1 ;;
  esac
  echo "[2/3] Đang tải Node.js v22 LTS (linux-$NODE_ARCH) vào ~/.local/node-v22..."
  NODE_FILE="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -oE "node-v22\.[0-9]+\.[0-9]+-linux-${NODE_ARCH}\.tar\.xz" | head -n 1)"
  if [ -z "$NODE_FILE" ]; then
    echo "Lỗi: Không tìm thấy bản tải Node.js v22 cho linux-$NODE_ARCH."
    exit 1
  fi
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  curl -fL "https://nodejs.org/dist/latest-v22.x/$NODE_FILE" -o "$TMP_DIR/$NODE_FILE"
  mkdir -p "$HOME/.local"
  rm -rf "$HOME/.local/node-v22"
  tar -xJf "$TMP_DIR/$NODE_FILE" -C "$TMP_DIR"
  mv "$TMP_DIR/${NODE_FILE%.tar.xz}" "$HOME/.local/node-v22"
  export PATH="$HOME/.local/node-v22/bin:$PATH"
  if [ -f "$HOME/.bashrc" ] && ! grep -q '\.local/node-v22/bin' "$HOME/.bashrc"; then
    echo 'export PATH="$HOME/.local/node-v22/bin:$PATH"' >> "$HOME/.bashrc"
  fi
fi
echo "[2/3] Node.js: $(node -v) ($(which node))"

# 3. Install npm packages (Electron + electron-builder)
echo "[3/3] Đang cài đặt thư viện ứng dụng (npm install)..."
npm install

chmod +x "$ROOT_DIR/MoGame_Linux.sh" "$ROOT_DIR/setup_and_run_linux.sh" 2>/dev/null || true

if [ "$INSTALL_ONLY" -eq 1 ]; then
  echo "=== Cài đặt hoàn tất! Mở game bằng: ./MoGame_Linux.sh ==="
  exit 0
fi

echo "=== Đang mở Survev Bot Battle... ==="
exec "$ROOT_DIR/MoGame_Linux.sh" "${PASS_ARGS[@]}"
