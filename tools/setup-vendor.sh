#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$ROOT/vendor" "$ROOT/logs"

if [ ! -d "$ROOT/vendor/sensitive-stop-words" ]; then
  git clone --depth 1 https://github.com/fwwdn/sensitive-stop-words.git "$ROOT/vendor/sensitive-stop-words"
fi

if [ ! -x "$ROOT/vendor/jlivertool/squashfs-root/AppRun" ]; then
  mkdir -p "$ROOT/vendor/jlivertool"
  cd "$ROOT/vendor/jlivertool"
  curl -fSL https://github.com/powerlive-io/JLiverTool/releases/download/v3.3.0/jlivertool_3.3.0_x86_64.AppImage -o jlivertool.AppImage
  chmod +x jlivertool.AppImage
  ./jlivertool.AppImage --appimage-extract >/dev/null
  rm -f jlivertool.AppImage
fi

echo "Vendor tools ready under $ROOT/vendor"
