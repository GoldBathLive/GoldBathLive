#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# 可选的本地服务：edge-tts 语音 + DSH 台词桥接（没装 node 就跳过，页面自动回落）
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
  if [ -d tts/node_modules/msedge-tts ]; then
    "$NODE_BIN" tts/server.mjs & pids+=($!)
  fi
  if [ -f dsh/bridge.mjs ]; then
    "$NODE_BIN" dsh/bridge.mjs & pids+=($!)
  fi
fi

python3 serve.py "$@"
