#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# 可选的本地服务：QQMusicApi + bilibili-ordersong-plugin + B站连接器 + 点歌服务 + edge-tts + 拉普拉斯大脑桥接
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
pids=()
cleanup() {
  if [ "${#pids[@]}" -gt 0 ]; then kill "${pids[@]}" 2>/dev/null || true; fi
}
trap cleanup EXIT INT TERM

if [ -f anchor-v4/live_server.py ]; then
  python3 anchor-v4/live_server.py >/dev/null 2>&1 & pids+=($!)
fi

if [ -n "$NODE_BIN" ]; then
  if [ -d music/QQMusicApi/node_modules ]; then
    (cd music/QQMusicApi && "$NODE_BIN" ./bin/www) & pids+=($!)
  fi
  if [ -d music/bilibili-ordersong-plugin/node_modules ]; then
    (cd music/bilibili-ordersong-plugin && "$NODE_BIN" ./app.js) & pids+=($!)
  fi
  "$NODE_BIN" bili_live/connector.mjs & pids+=($!)
  "$NODE_BIN" music/service.mjs & pids+=($!)
  if [ -d tts/node_modules/msedge-tts ]; then
    "$NODE_BIN" tts/server.mjs & pids+=($!)
  fi
  if [ -f dsh/bridge.mjs ]; then
    "$NODE_BIN" dsh/bridge.mjs & pids+=($!)
  fi
fi

python3 serve.py "$@"
