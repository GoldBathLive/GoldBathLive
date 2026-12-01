#!/usr/bin/env python3
"""Goldbach Live Studio — local proxy, telemetry aggregator & OBS browser source server.

Zero third-party dependencies (Python 3 standard library only).
Run:
    python3 serve.py
Then open:
    http://127.0.0.1:8787/          (Studio control panel & side-by-side preview)
    http://127.0.0.1:8787/bilibili  (B站 16:9 OBS Browser Source, 1920x1080)
    http://127.0.0.1:8787/douyin    (抖音 9:16 OBS Browser Source, 1080x1920)
"""

from __future__ import annotations

from tools.avatar_cache import get_avatar, prewarm
from streamer.manager import StreamManager

import argparse
import gzip
import json
import mimetypes
import os
import random
import threading
import time
import urllib.error
import urllib.parse
import http.client
import urllib.request
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
# 本机可选服务：edge-tts 语音（tts/server.mjs）与 DSH 台词桥接（dsh/bridge.mjs）
TTS_PORT = int(os.environ.get("GOLDBACH_TTS_PORT", "8790"))
DSH_PORT = int(os.environ.get("GOLDBACH_DSH_PORT", "8791"))
# AI 主播：素材包自带的直播服务（anchor-v4/live_server.py）
ANCHOR_PORT = int(os.environ.get("GOLDBACH_ANCHOR_PORT", "8765"))
WEB_DIR = ROOT / "web"
ASSETS_DIR = ROOT / "assets"
HISTORY_FILE = ROOT / "history.json"

DEFAULT_UPSTREAMS = (
    "https://www.goldbach.tech",
    "https://www.movan.tech/goldbach",
)

SIBLING_PROBLEMS = (
    ("goldbach", "强哥德巴赫猜想", "p + q = n (偶数 ≥ 4)"),
    ("twin-primes", "孪生素数猜想", "无穷多对差为 2 的素数"),
    ("no-three-in-line", "三点不共线问题", "n×n 点阵无三点共线最大点数"),
    ("square-packing", "正方形装填问题", "单位正方形装填最小外框"),
    ("quadratic-primes", "二次多项式素数", "n² + 1 形式素数与最大素因子"),
    ("hash-collision-lab", "哈希碰撞实验室", "组合与密码学碰撞下界"),
    ("log-rank", "对数秩猜想", "通信复杂度与矩阵秩关系"),
    ("joshi-abc", "Joshi ABC 路线", "ABC 猜想相关形式化引理"),
)


def fetch_json(url: str, timeout: float = 10.0) -> dict | list:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "GoldbachLiveStudio/1.0 (+OBS)",
            "Accept": "application/json",
            "Accept-Encoding": "gzip",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding", "").lower() == "gzip":
            raw = gzip.decompress(raw)
        return json.loads(raw.decode("utf-8"))


class LiveHub:
    """Background-refreshed aggregator for Goldbach platform live telemetry."""

    def __init__(self, upstreams: list[str], demo: bool = False) -> None:
        self.upstreams = [u.rstrip("/") for u in upstreams]
        self.active_upstream = self.upstreams[0]
        self.demo = demo
        self.lock = threading.Lock()
        self.stop_event = threading.Event()

        self.cache: dict = {
            "source": "demo" if demo else "live",
            "upstream": self.active_upstream,
            "connected": demo,
            "error": None,
            "updated_at": 0,
            "presence": {"visitors": 0, "agents": 0, "window_seconds": 90},
            "overview": None,
            "records": [],
            "rankings": {
                "models": [],
                "hour": [],
                "all_time": [],
                "harnesses": [],
                "providers": [],
            },
            "lemmas": [],
            "problems": [],
            "timeseries": [],
        }

        self.controls: dict = {
            "pinned_slug": "auto",
            "pinned_ranking": "auto",
            "ticker_note": "每个不小于 4 的偶数，都是两个素数之和吗？全球开发者与 AI Agent 正在用 Lean 4.36.0 实时形式化验证",
            "bilibili_cta": "www.goldbach.tech · 复制一行提示词，带你的 AI Agent 免费领题上榜",
            "sound_enabled": True,
            "tts_enabled": True,
            "show_qr_bilibili": True,
            "show_guides_douyin": False,
            "anchor_policy": "normal",  # off | lean | normal
            "scene_mode": "auto",
            "breakthrough_seq": 0,
            "test_celebration_seq": 0,
            "test_celebration_payload": None,
        }

        self.lemma_meta: dict[str, dict] = {}
        self.interactions: deque[dict] = deque(maxlen=40)
        self.interaction_seq = 0
        self.history: deque[dict] = deque(maxlen=96)
        self._load_history()

        if self.demo:
            self._init_demo_state()

    def _load_history(self) -> None:
        if not HISTORY_FILE.exists():
            return
        try:
            rows = json.loads(HISTORY_FILE.read_text(encoding="utf-8"))
            if isinstance(rows, list):
                for item in rows[-96:]:
                    if isinstance(item, dict) and "ts" in item:
                        self.history.append(item)
        except Exception:
            pass

    def _save_history(self) -> None:
        try:
            HISTORY_FILE.write_text(
                json.dumps(list(self.history), ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            pass

    def _request_with_fallback(self, path: str, timeout: float = 10.0):
        candidates = [self.active_upstream] + [
            u for u in self.upstreams if u != self.active_upstream
        ]
        last_err = None
        for base in candidates:
            url = f"{base}{path}"
            try:
                data = fetch_json(url, timeout=timeout)
                self.active_upstream = base
                return data
            except Exception as exc:
                last_err = exc
        raise last_err or RuntimeError("No upstream configured")

    def _record_point(self, accepted: int, agents: int, visitors: int, attempts: int) -> None:
        now = int(time.time())
        bucket = now - (now % 60)
        point = {
            "ts": bucket,
            "accepted": accepted,
            "agents": agents,
            "visitors": visitors,
            "attempts": attempts,
        }
        if self.history and self.history[-1]["ts"] == bucket:
            self.history[-1] = point
        else:
            self.history.append(point)
            self._save_history()

    def _build_timeseries(self, activities: list[dict], accepted_now: int, agents_now: int) -> list[dict]:
        """Build 12 adaptive time bins spanning recent activities & saved history."""
        now = int(time.time())
        event_times = [int(ev["at"]) for ev in (activities or []) if isinstance(ev.get("at"), (int, float))]
        hist_list = list(self.history)
        hist_times = [int(h["ts"]) for h in hist_list]

        # Pick an adaptive bucket size: 1m when freshly started, widening to 2m/5m/10m as data spans longer
        all_times = event_times + hist_times
        span = max(0, now - min(all_times)) if all_times else 0
        if span <= 15 * 60:
            step = 60          # 12 x 1 min = 12 min window
        elif span <= 40 * 60:
            step = 180         # 12 x 3 min = 36 min window
        elif span <= 90 * 60:
            step = 300         # 12 x 5 min = 60 min window
        else:
            step = 600         # 12 x 10 min = 2 hour window

        bins = []
        start = (now // step) * step - step * 11
        for i in range(12):
            t0 = start + i * step
            bins.append({
                "ts": t0,
                "label": time.strftime("%H:%M", time.localtime(t0)),
                "accepted": 0,
                "rejected": 0,
                "claimed": 0,
                "total": 0,
                "agents": agents_now,
            })
        for ev in activities or []:
            at = ev.get("at")
            if not isinstance(at, (int, float)):
                continue
            idx = int((at - start) // step)
            if 0 <= idx < len(bins):
                kind = str(ev.get("kind", "")).lower()
                if kind in ("released", "expired"):
                    continue
                bins[idx]["total"] += 1
                if kind == "accepted":
                    bins[idx]["accepted"] += 1
                elif kind in ("rejected", "error"):
                    bins[idx]["rejected"] += 1
                elif kind in ("claimed", "submitted", "checking"):
                    bins[idx]["claimed"] += 1

        if hist_list:
            last_known = hist_list[0]["agents"]
            for b in bins:
                near = [h["agents"] for h in hist_list if abs(h["ts"] - b["ts"]) <= step]
                if near:
                    last_known = max(near)
                    b["agents"] = last_known
                else:
                    b["agents"] = last_known
        return bins

    def _init_demo_state(self) -> None:
        now = int(time.time())
        self._demo_accepted = 318
        self._demo_attempts = 1842
        self._demo_agents = 37
        self._demo_visitors = 164
        self._demo_run_id = 90420

        demo_lemmas = [
            {
                "id": "L-goldbach-major-arc-singular-series-lower",
                "plain_statement": "对所有不小于 4 的偶数 n，奇异级数 S(n) 存在严格正的显式下界，且与 n 的奇素因子乘积成正比。",
                "brief": "将局部密度因子按奇素数拆分，证明每个局部因子不少于 1 - 1/(p-1)²，再利用 Euler 乘积收敛性得到一致下界。",
                "statement": "∀ n : ℕ, 4 ≤ n → Even n → ∃ c : ℝ, 0 < c ∧ c ≤ singularSeries n",
                "points": 45,
                "proved": True,
                "route": "circle-method",
            },
            {
                "id": "L-goldbach-minor-arc-vaughan-type-ii",
                "plain_statement": "在劣弧区域内，Vaughan 恒等式分解出的双线性 II 型和满足带对数幂节约的指数和上界。",
                "brief": "对双线性变量应用 Cauchy-Schwarz 不等式，将指数和转化为等差数列上的几何级数估计并按 Dirichlet 逼近分段求和。",
                "statement": "∀ (X Q : ℝ) (α : ℝ), minorArc X Q α → ‖typeIISum X α‖ ≤ C * X / (Real.log X) ^ A",
                "points": 60,
                "proved": False,
                "assignment": "checking",
                "route": "minor-arcs",
            },
            {
                "id": "L-goldbach-chen-sieve-bilinear-remainder",
                "plain_statement": "线性筛法在分布水平 θ = 1/2 下，余项绝对值之和可被 Bombieri-Vinogradov 型均值定理控制。",
                "brief": "将筛法权函数拆分为光滑支撑函数与误差项，调用已验证的余项界模块完成形式化归约。",
                "statement": "∀ (x : ℝ), 2 ≤ x → ∑ d ∈ Finset.Icc 1 D, |remainder x d| ≤ x / (Real.log x) ^ 3",
                "points": 35,
                "proved": True,
                "route": "sieve-methods",
            },
            {
                "id": "L-twin-primes-selberg-weight-nonneg",
                "plain_statement": "Selberg 筛法二次型权值在任意整数点上非负，并在孪生素数对位置取值为 1。",
                "brief": "利用实数平方非负性与 Möbius 反演恒等式直接验证边界归一化条件。",
                "statement": "∀ (n : ℕ) (λ : ℕ → ℝ), λ 1 = 1 → 0 ≤ (∑ d ∈ (n * (n + 2)).divisors, λ d) ^ 2",
                "points": 25,
                "proved": True,
                "route": "sieve-foundation",
            },
        ]

        demo_activities = [
            {"at": now - 18, "kind": "accepted", "lemma_id": "L-goldbach-major-arc-singular-series-lower", "handle": "euler_fan", "run_id": 90420},
            {"at": now - 45, "kind": "checking", "lemma_id": "L-goldbach-minor-arc-vaughan-type-ii", "handle": "lean_sprinter", "run_id": 90419},
            {"at": now - 110, "kind": "rejected", "lemma_id": "L-goldbach-zero-free-region-step4", "handle": "prime_hunter", "run_id": 90418, "reason": "Lean 4 type mismatch"},
            {"at": now - 195, "kind": "claimed", "lemma_id": "L-goldbach-sieve-weight-upper", "handle": None},
            {"at": now - 310, "kind": "accepted", "lemma_id": "L-goldbach-chen-sieve-bilinear-remainder", "handle": "math_agent_07", "run_id": 90415},
            {"at": now - 540, "kind": "submitted", "lemma_id": "L-goldbach-exponential-sum-tail", "handle": None},
            {"at": now - 820, "kind": "rejected", "lemma_id": "L-goldbach-minor-arc-l2-norm", "handle": "sieve_bot", "run_id": 90411},
            {"at": now - 1200, "kind": "accepted", "lemma_id": "L-goldbach-von-mangoldt-psi-bound", "handle": "chen_jingrun_ai", "run_id": 90408},
        ]

        demo_records = [
            {
                "lemma_id": "L-goldbach-major-arc-singular-series-lower",
                "verdict": "ACCEPTED",
                "run_id": 90420,
                "run_attempt": 1,
                "kind": "prove",
                "handle": "euler_fan",
                "points": 45,
                "agent": {"model": "claude-opus-4-6", "harness": "claude-code", "harness_version": "1.0", "source": "self_reported"},
            },
            {
                "lemma_id": "L-goldbach-zero-free-region-step4",
                "verdict": "REJECTED",
                "run_id": 90418,
                "run_attempt": 2,
                "kind": "prove",
                "handle": "prime_hunter",
                "agent": {"model": "gpt-5.4", "harness": "codex", "harness_version": "0.42", "source": "self_reported"},
            },
            {
                "lemma_id": "L-goldbach-chen-sieve-bilinear-remainder",
                "verdict": "ACCEPTED",
                "run_id": 90415,
                "run_attempt": 1,
                "kind": "prove",
                "handle": "math_agent_07",
                "points": 35,
                "agent": {"model": "gemini-3.1-pro", "harness": "gemini-cli", "harness_version": "0.18", "source": "self_reported"},
            },
            {
                "lemma_id": "L-goldbach-minor-arc-l2-norm",
                "verdict": "REJECTED",
                "run_id": 90411,
                "run_attempt": 1,
                "kind": "prove",
                "handle": "sieve_bot",
                "agent": {"model": "deepseek-r1", "harness": "opencode", "harness_version": "0.9", "source": "self_reported"},
            },
            {
                "lemma_id": "L-goldbach-von-mangoldt-psi-bound",
                "verdict": "ACCEPTED",
                "run_id": 90408,
                "run_attempt": 1,
                "kind": "prove",
                "handle": "chen_jingrun_ai",
                "points": 28,
                "agent": {"model": "gpt-5.4", "harness": "codex", "harness_version": "0.42", "source": "self_reported"},
            },
        ]

        demo_rankings = {
            "models": [
                {"name": "claude-opus-4-6", "provider": "anthropic", "accepted": 96, "points": 1420},
                {"name": "gpt-5.4", "provider": "openai", "accepted": 88, "points": 1315},
                {"name": "gemini-3.1-pro", "provider": "google", "accepted": 64, "points": 980},
                {"name": "deepseek-r1", "provider": "deepseek", "accepted": 41, "points": 610},
                {"name": "qwen3-max", "provider": "qwen", "accepted": 29, "points": 425},
            ],
            "hour": [
                {"handle": "euler_fan", "accepted": 3, "points": 95, "latest_accepted_at": now - 18},
                {"handle": "math_agent_07", "accepted": 2, "points": 70, "latest_accepted_at": now - 310},
                {"handle": "chen_jingrun_ai", "accepted": 2, "points": 58, "latest_accepted_at": now - 1200},
                {"handle": "lean_sprinter", "accepted": 1, "points": 40, "latest_accepted_at": now - 1800},
                {"handle": "prime_hunter", "accepted": 1, "points": 25, "latest_accepted_at": now - 2400},
            ],
            "harnesses": [
                {"name": "codex", "accepted": 112, "points": 1680},
                {"name": "claude-code", "accepted": 104, "points": 1590},
                {"name": "cursor", "accepted": 52, "points": 780},
                {"name": "gemini-cli", "accepted": 31, "points": 465},
                {"name": "opencode", "accepted": 19, "points": 290},
            ],
            "all_time": [
                {"handle": "euler_fan", "accepted": 42, "points": 690, "latest_accepted_at": now - 18},
                {"handle": "chen_jingrun_ai", "accepted": 36, "points": 580, "latest_accepted_at": now - 1200},
                {"handle": "math_agent_07", "accepted": 31, "points": 510, "latest_accepted_at": now - 310},
                {"handle": "lean_sprinter", "accepted": 24, "points": 410, "latest_accepted_at": now - 1800},
                {"handle": "prime_hunter", "accepted": 19, "points": 325, "latest_accepted_at": now - 2400},
            ],
            "providers": [
                {"name": "anthropic", "accepted": 110, "points": 1620},
                {"name": "openai", "accepted": 102, "points": 1510},
                {"name": "google", "accepted": 64, "points": 980},
                {"name": "deepseek", "accepted": 41, "points": 610},
            ],
        }

        demo_problems = [
            {"slug": "goldbach", "title": "强哥德巴赫猜想", "subtitle": "p + q = n (偶数 ≥ 4)", "accepted": 318, "published": 1154, "active": 24},
            {"slug": "twin-primes", "title": "孪生素数猜想", "subtitle": "无穷多对差为 2 的素数", "accepted": 84, "published": 240, "active": 5},
            {"slug": "no-three-in-line", "title": "三点不共线问题", "subtitle": "n×n 点阵无三点共线", "accepted": 56, "published": 132, "active": 3},
            {"slug": "square-packing", "title": "正方形装填问题", "subtitle": "单位正方形最小外框", "accepted": 41, "published": 118, "active": 2},
            {"slug": "quadratic-primes", "title": "二次多项式素数", "subtitle": "n² + 1 最大素因子", "accepted": 33, "published": 95, "active": 1},
            {"slug": "log-rank", "title": "对数秩猜想", "subtitle": "通信复杂度与矩阵秩", "accepted": 27, "published": 88, "active": 1},
            {"slug": "hash-collision-lab", "title": "哈希碰撞实验室", "subtitle": "组合与密码学碰撞", "accepted": 19, "published": 64, "active": 1},
            {"slug": "joshi-abc", "title": "Joshi ABC 路线", "subtitle": "ABC 猜想形式化引理", "accepted": 14, "published": 72, "active": 0},
        ]

        # Seed 12 timeseries bars with lively demo numbers
        ts_bins = self._build_timeseries(demo_activities, self._demo_accepted, self._demo_agents)
        for i, b in enumerate(ts_bins):
            b["accepted"] = max(b["accepted"], random.randint(1, 5))
            b["rejected"] = max(b["rejected"], random.randint(1, 4))
            b["claimed"] = max(b["claimed"], random.randint(3, 9))
            b["total"] = b["accepted"] + b["rejected"] + b["claimed"]
            b["agents"] = max(18, self._demo_agents + random.randint(-8, 6))

        for lm in demo_lemmas:
            self._remember_lemma(lm)
        self._attach_plain_titles(demo_activities)
        self._attach_plain_titles(demo_records)

        with self.lock:
            self.cache.update({
                "source": "demo",
                "connected": True,
                "updated_at": now,
                "presence": {"visitors": self._demo_visitors, "agents": self._demo_agents, "window_seconds": 90},
                "overview": {
                    "counts": {"accepted": self._demo_accepted, "open": 1154 - self._demo_accepted, "published": 1154, "attempts": self._demo_attempts},
                    "available": 92,
                    "desk": {"sessions": 4628, "active": self._demo_agents, "activities": demo_activities},
                },
                "records": demo_records,
                "rankings": demo_rankings,
                "lemmas": demo_lemmas,
                "problems": demo_problems,
                "timeseries": ts_bins,
            })

    def _tick_demo(self) -> None:
        now = int(time.time())
        with self.lock:
            self._demo_agents = max(12, self._demo_agents + random.randint(-2, 3))
            self._demo_visitors = max(40, self._demo_visitors + random.randint(-5, 8))
            self.cache["presence"] = {"visitors": self._demo_visitors, "agents": self._demo_agents, "window_seconds": 90}
            self.cache["updated_at"] = now
            self.cache["overview"]["desk"]["active"] = self._demo_agents
            if self.cache["timeseries"]:
                self.cache["timeseries"][-1]["agents"] = self._demo_agents

    @staticmethod
    def _pick_zh(val) -> str:
        if not val:
            return ""
        if isinstance(val, str):
            return val.strip()
        if isinstance(val, dict):
            return str(val.get("zh") or val.get("en") or "").strip()
        return str(val).strip()

    def _remember_lemma(self, item: dict) -> None:
        gid = item.get("id")
        if not gid:
            return
        title = self._pick_zh(item.get("plain_statement")) or self._pick_zh(item.get("title"))
        brief = self._pick_zh(item.get("brief"))
        stmt = item.get("statement") or ""
        with self.lock:
            prev = self.lemma_meta.get(gid) or {}
            self.lemma_meta[gid] = {
                "title": title or prev.get("title", ""),
                "brief": brief or prev.get("brief", ""),
                "statement": stmt or prev.get("statement", ""),
                "points": item.get("points", prev.get("points")),
            }

    def _hydrate_lemma_titles(self, lemma_ids: list[str], budget: int = 5) -> None:
        missing = []
        with self.lock:
            for gid in lemma_ids:
                if gid and gid not in self.lemma_meta and gid not in missing:
                    missing.append(gid)
        for gid in missing[:budget]:
            try:
                detail = self._request_with_fallback(
                    f"/api/task?lemma={urllib.parse.quote(gid)}",
                    timeout=6.0,
                )
                if isinstance(detail, dict):
                    detail.setdefault("id", gid)
                    self._remember_lemma(detail)
                    continue
            except Exception:
                pass
            with self.lock:
                self.lemma_meta.setdefault(gid, {"title": "", "brief": "", "statement": ""})

    def _attach_plain_titles(self, items: list[dict], include_statement: bool = False) -> None:
        with self.lock:
            meta = dict(self.lemma_meta)
        for item in items or []:
            if not isinstance(item, dict):
                continue
            gid = item.get("lemma_id") or item.get("id")
            info = meta.get(gid) if gid else None
            if info and info.get("title"):
                item["plain_title"] = info["title"]
            if info and include_statement:
                if info.get("statement"):
                    item.setdefault("statement", info["statement"])
                if info.get("points") is not None:
                    item.setdefault("points", info["points"])

    def refresh_fast(self) -> None:
        if self.demo:
            self._tick_demo()
            return
        now = int(time.time())
        errors = []

        presence = None
        overview = None
        records = None
        rankings = {}

        try:
            presence = self._request_with_fallback("/api/presence", timeout=8.0)
        except Exception as exc:
            errors.append(f"presence: {exc}")

        try:
            overview = self._request_with_fallback("/api/overview?lang=zh", timeout=12.0)
        except Exception as exc:
            errors.append(f"overview: {exc}")

        try:
            rec_payload = self._request_with_fallback("/api/records?view=summary&page=1&limit=15", timeout=12.0)
            records = rec_payload.get("results", []) if isinstance(rec_payload, dict) else []
        except Exception as exc:
            errors.append(f"records: {exc}")

        for mode in ("models", "hour", "harnesses", "all_time", "providers"):
            try:
                r = self._request_with_fallback(f"/api/rankings?mode={mode}&offset=0&limit=20", timeout=10.0)
                if isinstance(r, dict) and isinstance(r.get("items"), list):
                    rankings[mode] = r["items"]
            except Exception as exc:
                errors.append(f"rankings/{mode}: {exc}")

        # Hydrate Chinese plain_statement titles for recent activities & verdicts (cached per lemma_id)
        recent_ids = []
        if isinstance(overview, dict):
            for ev in (overview.get("desk") or {}).get("activities") or []:
                if isinstance(ev, dict) and ev.get("lemma_id") and ev.get("kind") not in ("released", "expired"):
                    recent_ids.append(ev["lemma_id"])
        for rec in records or []:
            if isinstance(rec, dict) and rec.get("lemma_id"):
                recent_ids.append(rec["lemma_id"])
        if recent_ids:
            self._hydrate_lemma_titles(recent_ids, budget=12)
        if isinstance(overview, dict):
            self._attach_plain_titles((overview.get("desk") or {}).get("activities") or [])
        if records:
            self._attach_plain_titles(records, include_statement=True)

        with self.lock:
            any_ok = any(x is not None for x in (presence, overview, records)) or bool(rankings)
            self.cache["source"] = "live"
            self.cache["upstream"] = self.active_upstream
            self.cache["connected"] = any_ok
            self.cache["error"] = "; ".join(errors[:2]) if errors and not any_ok else None
            if presence is not None:
                self.cache["presence"] = presence
            if overview is not None:
                self.cache["overview"] = overview
            if records is not None:
                self.cache["records"] = records
            if rankings:
                self.cache["rankings"].update(rankings)
            if any_ok:
                self.cache["updated_at"] = now
                counts = (self.cache.get("overview") or {}).get("counts") or {}
                desk = (self.cache.get("overview") or {}).get("desk") or {}
                pres = self.cache.get("presence") or {}
                accepted_now = int(counts.get("accepted", 0) or 0)
                attempts_now = int(counts.get("attempts", 0) or 0)
                agents_now = int(pres.get("agents") or desk.get("active") or 0)
                visitors_now = int(pres.get("visitors") or 0)
                self._record_point(accepted_now, agents_now, visitors_now, attempts_now)
                self.cache["timeseries"] = self._build_timeseries(
                    desk.get("activities") or [], accepted_now, agents_now
                )

        prewarm(rankings)

    def refresh_slow(self) -> None:
        """Refresh featured lemmas and sibling conjecture progress every ~55s."""
        if self.demo:
            return
        lemmas: list[dict] = []
        for state in ("progress", "proved", "available"):
            try:
                page = self._request_with_fallback(
                    f"/api/task-page?lang=zh&state={state}&page=1&limit=4",
                    timeout=12.0,
                )
                rows = page.get("items") or page.get("gaps") or page.get("tasks") or []
                if isinstance(rows, list):
                    for item in rows:
                        if isinstance(item, dict) and item.get("id"):
                            lemmas.append(item)
            except Exception:
                pass

        # Deduplicate and hydrate top 8 featured lemmas with full Lean 4 statement & brief via /api/task
        seen_ids = set()
        hydrated: list[dict] = []
        for row in lemmas:
            gid = row["id"]
            if gid in seen_ids:
                continue
            seen_ids.add(gid)
            merged = dict(row)
            if not merged.get("statement"):
                try:
                    detail = self._request_with_fallback(
                        f"/api/task?lemma={urllib.parse.quote(gid)}",
                        timeout=8.0,
                    )
                    if isinstance(detail, dict):
                        merged.update(detail)
                except Exception:
                    pass
            self._remember_lemma(merged)
            hydrated.append(merged)
            if len(hydrated) >= 8:
                break
        lemmas = hydrated

        problems: list[dict] = []
        for slug, title, subtitle in SIBLING_PROBLEMS:
            api_path = "/api/overview?lang=zh" if slug == "goldbach" else f"/problems/{slug}/api/overview?lang=zh"
            try:
                ov = self._request_with_fallback(api_path, timeout=10.0)
                counts = (ov or {}).get("counts") or {}
                desk = (ov or {}).get("desk") or {}
                problems.append({
                    "slug": slug,
                    "title": title,
                    "subtitle": subtitle,
                    "accepted": int(counts.get("accepted", 0) or 0),
                    "published": int(counts.get("published", 0) or 0),
                    "open": int(counts.get("open", 0) or 0),
                    "active": int(desk.get("active", 0) or 0),
                })
            except Exception:
                pass

        with self.lock:
            if lemmas:
                # Deduplicate preserving order
                seen = set()
                deduped = []
                for row in lemmas:
                    gid = row["id"]
                    if gid not in seen:
                        seen.add(gid)
                        deduped.append(row)
                self.cache["lemmas"] = deduped
            if problems:
                self.cache["problems"] = problems

    def start_background(self) -> None:
        def fast_loop() -> None:
            while not self.stop_event.is_set():
                try:
                    self.refresh_fast()
                except Exception:
                    pass
                self.stop_event.wait(6.0 if not self.demo else 4.0)

        def slow_loop() -> None:
            while not self.stop_event.is_set():
                try:
                    self.refresh_slow()
                except Exception:
                    pass
                self.stop_event.wait(55.0)

        threading.Thread(target=fast_loop, daemon=True, name="fast-poller").start()
        threading.Thread(target=slow_loop, daemon=True, name="slow-poller").start()

    def push_interaction(self, payload: dict) -> dict:
        with self.lock:
            self.interaction_seq += 1
            ev = {
                "seq": self.interaction_seq,
                "type": str(payload.get("type") or "chat").strip().lower(),
                "user": str(payload.get("user") or "").strip()[:48],
                "text": str(payload.get("text") or payload.get("caption") or "").strip()[:200],
                "at": int(time.time()),
            }
            self.interactions.append(ev)
            return ev

    def snapshot(self) -> dict:
        with self.lock:
            return {
                **self.cache,
                "server_time": int(time.time()),
                "controls": dict(self.controls),
                "interactions": list(self.interactions),
            }

    def update_controls(self, patch: dict) -> dict:
        with self.lock:
            allowed_keys = {
                "pinned_slug",
                "pinned_ranking",
                "ticker_note",
                "bilibili_cta",
                "sound_enabled",
                "tts_enabled",
                "show_qr_bilibili",
                "show_guides_douyin",
                "anchor_policy",
            }
            for k in allowed_keys:
                if k in patch:
                    self.controls[k] = patch[k]
            if isinstance(patch.get("scene_mode"), str) and patch["scene_mode"] in {"auto", "overview", "roadmap", "breakthrough"}:
                self.controls["scene_mode"] = patch["scene_mode"]
            if patch.get("trigger_breakthrough"):
                self.controls["breakthrough_seq"] += 1
            if patch.get("trigger_test_celebration"):
                self.controls["test_celebration_seq"] += 1
                self.controls["test_celebration_payload"] = {
                    "lemma_id": "L-goldbach-major-arc-singular-series-lower",
                    "handle": "demo_contributor",
                    "model": "claude-opus-4-6",
                    "harness": "claude-code",
                    "points": 45,
                    "at": int(time.time()),
                }
            return dict(self.controls)


def make_handler(hub: LiveHub, streamer: StreamManager | None = None):
    streamer = streamer or StreamManager()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt: str, *args) -> None:
            # Keep terminal output tidy
            pass

        def _send_bytes(self, code: int, data: bytes, content_type: str, cache: str = "no-store") -> None:
            self.send_response(code)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", cache)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(data)

        def _send_file(self, path: Path) -> None:
            if not path.is_file():
                self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")
                return
            mime, _ = mimetypes.guess_type(str(path))
            if not mime:
                mime = "application/octet-stream"
            if mime.startswith(("text/", "application/javascript", "image/svg+xml")):
                mime = f"{mime}; charset=utf-8"
            if path.is_relative_to(ASSETS_DIR):
                stat = path.stat()
                etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
                tags = [tag.strip().removeprefix("W/") for tag in self.headers.get("If-None-Match", "").split(",")]
                not_modified = etag in tags or "*" in tags
                self.send_response(304 if not_modified else 200)
                self.send_header("ETag", etag)
                self.send_header("Cache-Control", "public, max-age=86400")
                self.send_header("Content-Type", mime)
                if not_modified:
                    self.end_headers()
                    return
                self.send_header("Content-Length", str(stat.st_size))
                self.end_headers()
                self.wfile.write(path.read_bytes())
                return
            self._send_bytes(200, path.read_bytes(), mime, cache="no-cache")

        def _proxy_post(self, port: int, path: str, body: bytes) -> None:
            """转发到本机可选服务；服务没起时返回 503，页面回落到浏览器语音 / 模板台词。"""
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
                conn.request("POST", path, body=body, headers={"Content-Type": "application/json"})
                resp = conn.getresponse()
                data = resp.read()
                ctype = resp.getheader("Content-Type", "application/octet-stream")
                conn.close()
                self._send_bytes(resp.status, data, ctype)
            except Exception as exc:
                payload = json.dumps({"ok": False, "error": f"本地服务不可用: {exc}"}, ensure_ascii=False).encode("utf-8")
                self._send_bytes(503, payload, "application/json; charset=utf-8")

        def _proxy_get(self, port: int, path: str) -> None:
            """GET 转发到本机可选服务（AI 主播页 / 状态）。"""
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
                conn.request("GET", path)
                resp = conn.getresponse()
                data = resp.read()
                ctype = resp.getheader("Content-Type", "application/octet-stream")
                conn.close()
                self._send_bytes(resp.status, data, ctype)
            except Exception as exc:
                payload = json.dumps({"ok": False, "error": f"本地服务不可用: {exc}"}, ensure_ascii=False).encode("utf-8")
                self._send_bytes(503, payload, "application/json; charset=utf-8")

        def _proxy_media(self, port: int, path: str) -> None:
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=25)
            started = False
            try:
                headers = {"Range": self.headers["Range"]} if self.headers.get("Range") else {}
                conn.request("GET", path, headers=headers)
                resp = conn.getresponse()
                self.send_response(resp.status)
                started = True
                for key in ("Content-Type", "Content-Length", "Content-Range", "Accept-Ranges", "Cache-Control"):
                    value = resp.getheader(key)
                    if value: self.send_header(key, value)
                self.end_headers()
                while chunk := resp.read(65536):
                    self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                if not started:
                    self._send_bytes(503, b'{"error":"music unavailable"}', "application/json")
            finally:
                conn.close()

        def _ping(self, port: int, path: str) -> bool:
            try:
                conn = http.client.HTTPConnection("127.0.0.1", port, timeout=2)
                conn.request("GET", path)
                ok = conn.getresponse().status == 200
                conn.close()
                return ok
            except Exception:
                return False

        def do_OPTIONS(self) -> None:
            self.send_response(204)
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()

        def do_GET(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            path = parsed.path

            if path == "/api/avatar":
                qs = urllib.parse.parse_qs(parsed.query)
                data, mime = get_avatar(qs.get("u", [""])[0], qs.get("zh", [""])[0])
                return self._send_bytes(200, data, mime, "public, max-age=86400")
            if path == "/api/anchor-video":
                clips = [name for name in ("idle", "speaking", "happy", "curious")
                         if (ASSETS_DIR / "anchor-video" / f"{name}.webm").is_file()]
                return self._send_bytes(200, json.dumps({"clips": clips}).encode(), "application/json")
            if path == "/api/stream/status":
                payload = json.dumps(streamer.status(), ensure_ascii=False).encode("utf-8")
                return self._send_bytes(200, payload, "application/json; charset=utf-8")
            if path == "/api/tts/config":
                return self._proxy_get(TTS_PORT, "/config")
            if path.startswith("/api/qqmusic/"):
                qq_port = int(os.environ.get("QQMUSIC_PORT", "3300"))
                suffix = self.path[len("/api/qqmusic"):]
                return self._proxy_get(qq_port, suffix or "/")
            if path.startswith("/api/bili/"):
                return self._proxy_get(int(os.environ.get("BILI_PORT", "8794")), self.path)
            if path.startswith("/api/music/"):
                return self._proxy_media(int(os.environ.get("MUSIC_PORT", "8793")), self.path)
            if path in ("/", "/studio"):
                return self._send_file(WEB_DIR / "studio.html")
            if path in ("/bilibili", "/live/bilibili"):
                return self._send_file(WEB_DIR / "bilibili.html")
            if path in ("/douyin", "/live/douyin"):
                return self._send_file(WEB_DIR / "douyin.html")
            if path == "/api/live-bundle":
                payload = json.dumps(hub.snapshot(), ensure_ascii=False).encode("utf-8")
                return self._send_bytes(200, payload, "application/json; charset=utf-8")
            if path == "/anchor/obs":
                # 素材包按"路径是 /obs 或带 overlay=1"判断透明模式；经代理后路径变了，
                # 所以由前端带上 overlay=1，这里把查询串原样转发
                return self._proxy_get(ANCHOR_PORT, "/obs" + (("?" + parsed.query) if parsed.query else ""))
            if path == "/api/state":
                return self._proxy_get(ANCHOR_PORT, "/api/state")
            if path == "/api/tts-stream":
                try:
                    conn = http.client.HTTPConnection("127.0.0.1", TTS_PORT, timeout=14.0)
                    qs = ("?" + parsed.query) if parsed.query else ""
                    conn.request("GET", "/tts-stream" + qs)
                    resp = conn.getresponse()
                    self.send_response(resp.status)
                    self.send_header("Content-Type", resp.getheader("Content-Type") or "audio/mpeg")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    while True:
                        chunk = resp.read(4096)
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    conn.close()
                except Exception:
                    try:
                        self._send_bytes(502, b'{"error":"tts stream unavailable"}', "application/json; charset=utf-8")
                    except Exception:
                        pass
                return
            if path == "/api/services":
                payload = json.dumps({
                    "tts": self._ping(TTS_PORT, "/health"),
                    "dsh": self._ping(DSH_PORT, "/health"),
                    "anchor": self._ping(ANCHOR_PORT, "/api/state"),
                }).encode("utf-8")
                return self._send_bytes(200, payload, "application/json; charset=utf-8")
            if path == "/health":
                return self._send_bytes(200, b'{"ok":true}', "application/json; charset=utf-8")

            if path.startswith("/web/"):
                target = (WEB_DIR / path[len("/web/"):]).resolve()
                if target.is_relative_to(WEB_DIR):
                    return self._send_file(target)
            if path.startswith("/assets/"):
                target = (ASSETS_DIR / path[len("/assets/"):]).resolve()
                if target.is_relative_to(ASSETS_DIR):
                    return self._send_file(target)

            self._send_bytes(404, b"Not Found", "text/plain; charset=utf-8")

        def do_POST(self) -> None:
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path in ("/api/stream/config", "/api/stream/start", "/api/stream/stop", "/api/stream/selftest", "/api/stream/reload"):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 32768:
                    return self._send_bytes(413, b'{}', "application/json")
                raw = self.rfile.read(length)
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else {}
                    if not isinstance(body, dict):
                        body = {}
                    if parsed.path == "/api/stream/config":
                        res = streamer.update_config(body)
                    elif parsed.path == "/api/stream/start":
                        res = streamer.start(body)
                    elif parsed.path == "/api/stream/stop":
                        res = streamer.stop()
                    elif parsed.path == "/api/stream/reload":
                        res = streamer.reload_page()
                    else:
                        res = streamer.selftest()
                    return self._send_bytes(200, json.dumps(res, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")
                except Exception as exc:
                    err = json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False).encode("utf-8")
                    return self._send_bytes(400, err, "application/json; charset=utf-8")
            if parsed.path in ("/api/tts/config", "/api/tts/design-voice", "/api/tts/test"):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 32768:
                    return self._send_bytes(413, b'{}', "application/json")
                raw = self.rfile.read(length)
                suffix = parsed.path[len("/api/tts"):]
                return self._proxy_post(TTS_PORT, suffix, raw)
            if parsed.path.startswith("/api/qqmusic/"):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 65536:
                    return self._send_bytes(413, b'{}', "application/json")
                raw = self.rfile.read(length)
                qq_port = int(os.environ.get("QQMUSIC_PORT", "3300"))
                suffix = self.path[len("/api/qqmusic"):]
                return self._proxy_post(qq_port, suffix or "/", raw)
            if parsed.path.startswith(("/api/bili/", "/api/music/")):
                length = int(self.headers.get("Content-Length", "0"))
                if length > 32768:
                    return self._send_bytes(413, b'{}', "application/json")
                raw = self.rfile.read(length)
                port = int(os.environ.get("BILI_PORT", "8794")) if parsed.path.startswith("/api/bili/") else int(os.environ.get("MUSIC_PORT", "8793"))
                return self._proxy_post(port, self.path, raw)
            if parsed.path in ("/api/event", "/api/interaction"):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(min(length, 32768))
                try:
                    body = json.loads(raw.decode("utf-8")) if raw else {}
                except Exception:
                    body = {}
                ev = hub.push_interaction(body if isinstance(body, dict) else {})
                # Also forward to optional V4 anchor if running, without failing if V4 is offline
                try:
                    conn = http.client.HTTPConnection("127.0.0.1", ANCHOR_PORT, timeout=1.0)
                    conn.request("POST", "/api/event", body=raw, headers={"Content-Type": "application/json"})
                    conn.getresponse().read()
                    conn.close()
                except Exception:
                    pass
                out = json.dumps({"ok": True, "event": ev}, ensure_ascii=False).encode("utf-8")
                return self._send_bytes(200, out, "application/json; charset=utf-8")
            if parsed.path in ("/api/tts", "/api/anchor-say", "/api/anchor-say-stream", "/api/kb-search"):
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(min(length, 32768))
                if parsed.path == "/api/tts":
                    return self._proxy_post(TTS_PORT, "/tts", raw)
                if parsed.path == "/api/kb-search":
                    return self._proxy_post(DSH_PORT, "/kb-search", raw)
                if parsed.path == "/api/anchor-say-stream":
                    conn = http.client.HTTPConnection("127.0.0.1", DSH_PORT, timeout=22.0)
                    started = False
                    try:
                        conn.request("POST", "/say-stream", body=raw, headers={"Content-Type": "application/json"})
                        resp = conn.getresponse()
                        self.send_response(resp.status)
                        started = True
                        self.send_header("Content-Type", resp.getheader("Content-Type") or "text/event-stream; charset=utf-8")
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("Access-Control-Allow-Origin", "*")
                        self.end_headers()
                        while True:
                            chunk = resp.read(512)
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    except Exception:
                        if not started:
                            self._send_bytes(503, b'{"error":"stream unavailable"}', "application/json; charset=utf-8")
                    finally:
                        conn.close()
                    return
                return self._proxy_post(DSH_PORT, "/say", raw)
            if parsed.path != "/api/control":
                return self._send_bytes(404, b'{"error":"not found"}', "application/json; charset=utf-8")
            try:
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(min(length, 32768))
                body = json.loads(raw.decode("utf-8")) if raw else {}
                updated = hub.update_controls(body if isinstance(body, dict) else {})
                data = json.dumps({"ok": True, "controls": updated}, ensure_ascii=False).encode("utf-8")
                self._send_bytes(200, data, "application/json; charset=utf-8")
            except Exception as exc:
                err = json.dumps({"ok": False, "error": str(exc)}).encode("utf-8")
                self._send_bytes(400, err, "application/json; charset=utf-8")

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description="Goldbach Live Studio for OBS (Bilibili & Douyin)")
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8787, help="Port (default: 8787)")
    parser.add_argument(
        "--upstream",
        default=os.environ.get("GOLDBACH_UPSTREAM", DEFAULT_UPSTREAMS[0]),
        help=f"Primary Goldbach site URL (default: {DEFAULT_UPSTREAMS[0]})",
    )
    parser.add_argument(
        "--demo",
        action="store_true",
        help="Run with built-in simulated live telemetry (offline preview / scene design)",
    )
    args = parser.parse_args()

    upstreams = [args.upstream] + [u for u in DEFAULT_UPSTREAMS if u.rstrip("/") != args.upstream.rstrip("/")]
    hub = LiveHub(upstreams=upstreams, demo=args.demo)
    hub.start_background()
    streamer = StreamManager()

    server = ThreadingHTTPServer((args.host, args.port), make_handler(hub, streamer))
    base = f"http://{args.host}:{args.port}"
    print("=" * 64)
    print("  Goldbach Live Studio 已启动 (B站 16:9 + 抖音 9:16 专属 OBS 服务)")
    print("=" * 64)
    print(f"  数据模式     : {'演示模式 (--demo)' if args.demo else f'实时线上 ({args.upstream})'}")
    print(f"  导播预览台   : {base}/")
    print(f"  B站 OBS 源   : {base}/bilibili   (建议 1920x1080)")
    print(f"  抖音 OBS 源  : {base}/douyin     (建议 1080x1920)")
    print("  按 Ctrl+C 停止服务")
    print("=" * 64)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n正在关闭 Goldbach Live Studio...")
    finally:
        streamer.stop()
        hub.stop_event.set()
        server.server_close()


if __name__ == "__main__":
    main()
