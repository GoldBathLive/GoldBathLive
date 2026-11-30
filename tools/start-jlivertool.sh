#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP="$ROOT/vendor/jlivertool/squashfs-root/AppRun"
if [ ! -x "$APP" ]; then
  echo "JLiverTool not found at $APP" >&2
  exit 1
fi
exec "$APP" "$@"
