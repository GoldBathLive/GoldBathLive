"""Headless 24/7 Bilibili RTMP streamer: Xvfb + Chrome + PipeWire null sink + AMD 780M VAAPI ffmpeg."""

from __future__ import annotations

import json
import base64
import hashlib
import socket
import struct
import urllib.request
import urllib.parse
import os
import re
import shutil
import signal
import subprocess
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = Path(__file__).resolve().parent / "stream_config.json"
CHROME_PROFILE = ROOT / "cache" / "stream-chrome-profile"
SINK_NAME = "goldbach_live_sink"
VAAPI_DEVICE = "/dev/dri/renderD128"


def _find_chrome() -> str:
    candidates = [
        shutil.which("google-chrome-stable"),
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
    ]
    for c in candidates:
        if c:
            return c
    for p in sorted((Path.home() / ".cache" / "ms-playwright").glob("chromium-*/chrome-linux64/chrome"), reverse=True):
        if p.exists():
            return str(p)
    return ""


def _pick_free_display() -> int:
    for d in range(99, 79, -1):
        if not Path(f"/tmp/.X{d}-lock").exists():
            return d
    return 99


def _mask_secret(s: str) -> str:
    s = (s or "").strip()
    if not s:
        return ""
    if len(s) <= 8:
        return "****"
    return f"{s[:4]}****{s[-4:]}"


def _join_rtmp(server: str, key: str) -> str:
    server = (server or "").strip()
    key = (key or "").strip()
    if not server:
        return ""
    if not key:
        return server
    if server.endswith("/"):
        return server + key.lstrip("/")
    return server + "/" + key.lstrip("/")


class StreamManager:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.config = self._load_config()
        self.running = False
        self.stop_requested = False
        self.started_at = 0.0
        self.restarts = 0
        self.last_error = ""
        self.stats: dict = {"fps": "", "bitrate": "", "time": "", "speed": "", "encoder": "h264_vaapi (Radeon 780M)"}

        self._sink_module_id: str | None = None
        self._display_num: int | None = None
        self._xvfb: subprocess.Popen | None = None
        self._chrome: subprocess.Popen | None = None
        self._ffmpeg: subprocess.Popen | None = None
        self._worker: threading.Thread | None = None

    def _load_config(self) -> dict:
        cfg = {
            "rtmp_server": "rtmp://live-push.bilivideo.com/live-bvc/",
            "stream_key": "",
            "bitrate_k": 4500,
            "fps": 30,
            "page_url": "http://127.0.0.1:8787/bilibili",
        }
        try:
            if CONFIG_PATH.exists():
                saved = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
                if isinstance(saved, dict):
                    cfg.update(saved)
        except Exception:
            pass
        return cfg

    def _save_config(self) -> None:
        CONFIG_PATH.parent.mkdir(parents=True, exist_ok=True)
        CONFIG_PATH.write_text(json.dumps(self.config, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.chmod(CONFIG_PATH, 0o600)
        except Exception:
            pass

    def update_config(self, patch: dict) -> dict:
        with self.lock:
            if isinstance(patch.get("rtmp_server"), str):
                self.config["rtmp_server"] = patch["rtmp_server"].strip()
            if isinstance(patch.get("stream_key"), str) and patch["stream_key"].strip():
                self.config["stream_key"] = patch["stream_key"].strip()
            if patch.get("clear_stream_key"):
                self.config["stream_key"] = ""
            if patch.get("bitrate_k") is not None:
                try:
                    self.config["bitrate_k"] = max(1500, min(10000, int(patch["bitrate_k"])))
                except Exception:
                    pass
            if patch.get("fps") is not None:
                try:
                    self.config["fps"] = 60 if int(patch["fps"]) >= 60 else 30
                except Exception:
                    pass
            if isinstance(patch.get("page_url"), str) and patch["page_url"].strip():
                url = patch["page_url"].strip()
                if url.startswith(("http://127.0.0.1:", "http://localhost:")):
                    self.config["page_url"] = url
            self._save_config()
            return self.status_unlocked()

    def status_unlocked(self) -> dict:
        uptime = int(time.time() - self.started_at) if (self.running and self.started_at > 0) else 0
        return {
            "ok": True,
            "running": self.running,
            "uptime_s": uptime,
            "restarts": self.restarts,
            "last_error": self.last_error,
            "stats": dict(self.stats),
            "vaapi_available": Path(VAAPI_DEVICE).exists(),
            "chrome_bin": bool(_find_chrome()),
            "rtmp_server": self.config.get("rtmp_server", ""),
            "stream_key_configured": bool(self.config.get("stream_key")),
            "masked_stream_key": _mask_secret(self.config.get("stream_key", "")),
            "bitrate_k": int(self.config.get("bitrate_k", 4500)),
            "fps": int(self.config.get("fps", 30)),
            "page_url": self.config.get("page_url", "http://127.0.0.1:8787/bilibili"),
        }

    def status(self) -> dict:
        with self.lock:
            return self.status_unlocked()

    def _ensure_virtual_sink(self) -> None:
        out = subprocess.run(["pactl", "list", "short", "sinks"], capture_output=True, text=True, timeout=5)
        if SINK_NAME in (out.stdout or ""):
            return
        res = subprocess.run(
            [
                "pactl",
                "load-module",
                "module-null-sink",
                f"sink_name={SINK_NAME}",
                "sink_properties=device.description=GoldbachLiveSink",
            ],
            capture_output=True,
            text=True,
            timeout=5,
        )
        if res.returncode != 0:
            raise RuntimeError(f"创建虚拟声卡失败: {(res.stderr or res.stdout).strip()}")
        self._sink_module_id = (res.stdout or "").strip() or None
        subprocess.run(["pactl", "set-sink-mute", SINK_NAME, "0"], capture_output=True, timeout=5)
        subprocess.run(["pactl", "set-sink-volume", SINK_NAME, "100%"], capture_output=True, timeout=5)

    def _cleanup_virtual_sink(self) -> None:
        if self._sink_module_id:
            try:
                subprocess.run(["pactl", "unload-module", self._sink_module_id], capture_output=True, timeout=5)
            except Exception:
                pass
            self._sink_module_id = None

    @staticmethod
    def _kill_proc(proc: subprocess.Popen | None) -> None:
        if not proc:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=2)
        except Exception:
            pass

    def _start_display_and_chrome(self, page_url: str) -> int:
        chrome_bin = _find_chrome()
        if not chrome_bin:
            raise RuntimeError("未找到 Chromium / Google Chrome 可执行文件")
        display_num = _pick_free_display()
        self._display_num = display_num
        self._xvfb = subprocess.Popen(
            ["Xvfb", f":{display_num}", "-screen", "0", "1920x1080x24", "-nolisten", "tcp", "-ac"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        time.sleep(0.8)
        if self._xvfb.poll() is not None:
            raise RuntimeError(f"Xvfb :{display_num} 启动失败")

        CHROME_PROFILE.mkdir(parents=True, exist_ok=True)
        default_dir = CHROME_PROFILE / "Default"
        default_dir.mkdir(parents=True, exist_ok=True)
        prefs_file = default_dir / "Preferences"
        try:
            prefs = json.loads(prefs_file.read_text(encoding="utf-8")) if prefs_file.exists() else {}
        except Exception:
            prefs = {}
        prefs.setdefault("translate", {})["enabled"] = False
        prefs.setdefault("intl", {})["accept_languages"] = "zh-CN,zh"
        prefs_file.write_text(json.dumps(prefs, ensure_ascii=False), encoding="utf-8")

        env = os.environ.copy()
        env["DISPLAY"] = f":{display_num}"
        env["PULSE_SINK"] = SINK_NAME
        env["LANG"] = "zh_CN.UTF-8"
        env.pop("WAYLAND_DISPLAY", None)

        self._launch_chrome(chrome_bin, page_url, env)
        return display_num

    def _launch_chrome(self, chrome_bin: str, page_url: str, env: dict) -> None:
        cmd = [
            chrome_bin,
            "--remote-debugging-port=9222",
            "--remote-debugging-address=127.0.0.1",
            f"--user-data-dir={CHROME_PROFILE}",
            "--lang=zh-CN",
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-infobars",
            "--disable-session-crashed-bubble",
            "--disable-translate",
            "--disable-features=Translate,TranslateUI,OptimizationHints",
            "--autoplay-policy=no-user-gesture-required",
            "--disable-background-timer-throttling",
            "--disable-renderer-backgrounding",
            "--disable-backgrounding-occluded-windows",
            "--disable-gpu",
            "--disable-gpu-compositing",
            "--disable-software-rasterizer",
            "--window-size=1920,1080",
            "--window-position=0,0",
            "--force-device-scale-factor=1",
            "--kiosk",
            page_url,
        ]
        self._chrome = subprocess.Popen(cmd, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        time.sleep(2.4)
        if self._chrome.poll() is not None:
            raise RuntimeError("无头浏览器启动失败")

    def reload_page(self) -> dict:
        """Reload only the Chrome page through loopback CDP; leave capture running."""
        try:
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open("http://127.0.0.1:9222/json/list", timeout=3) as response:
                targets = json.load(response)
            pages = [t for t in targets if t.get("type") == "page" and t.get("webSocketDebuggerUrl")]
            if not pages:
                raise RuntimeError("Chrome CDP 尚无可用页面，请等待 Chrome 启动")
            target = next((t for t in pages if t.get("url") == self.config.get("page_url")), pages[0])
            url = urllib.parse.urlsplit(target["webSocketDebuggerUrl"])
            if url.scheme != "ws" or url.hostname not in ("127.0.0.1", "localhost") or url.port != 9222:
                raise RuntimeError("Chrome CDP 返回了非本机调试地址")
            with socket.create_connection(("127.0.0.1", 9222), timeout=3) as sock:
                sock.settimeout(3)
                key = base64.b64encode(os.urandom(16)).decode("ascii")
                path = url.path + ("?" + url.query if url.query else "")
                sock.sendall((f"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:9222\r\n"
                              f"Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\n"
                              "Sec-WebSocket-Version: 13\r\n\r\n").encode("ascii"))
                # Read exactly through the headers, preserving any following CDP frames.
                headers = bytearray()
                while not headers.endswith(b"\r\n\r\n"):
                    chunk = sock.recv(1)
                    if not chunk or len(headers) > 16384:
                        raise RuntimeError("Chrome CDP WebSocket 握手中断")
                    headers.extend(chunk)
                lines = headers.decode("latin1").split("\r\n")
                fields = {name.lower(): value.strip() for line in lines[1:] if ":" in line
                          for name, value in [line.split(":", 1)]}
                accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
                if lines[0].split()[1] != "101" or fields.get("sec-websocket-accept", "").strip() != accept:
                    raise RuntimeError("Chrome CDP WebSocket 握手失败")

                def send_frame(payload: bytes, opcode: int = 1) -> None:
                    mask = os.urandom(4)
                    size = len(payload)
                    length = bytes([0x80 | size]) if size < 126 else b"\xfe" + struct.pack("!H", size)
                    sock.sendall(bytes([0x80 | opcode]) + length + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

                def read_exact(size: int) -> bytes:
                    result = bytearray()
                    while len(result) < size:
                        chunk = sock.recv(size - len(result))
                        if not chunk:
                            raise RuntimeError("Chrome CDP 连接已关闭")
                        result.extend(chunk)
                    return bytes(result)

                send_frame(json.dumps({"id": 1, "method": "Page.reload", "params": {"ignoreCache": True}}).encode())
                deadline = time.monotonic() + 3
                message = bytearray()
                while time.monotonic() < deadline:
                    sock.settimeout(max(0.01, deadline - time.monotonic()))
                    first, second = read_exact(2)
                    size = second & 127
                    if size == 126:
                        size = struct.unpack("!H", read_exact(2))[0]
                    elif size == 127:
                        size = struct.unpack("!Q", read_exact(8))[0]
                    if size + len(message) > 1048576:
                        raise RuntimeError("Chrome CDP 响应过大")
                    mask = read_exact(4) if second & 128 else None
                    payload = read_exact(size)
                    if mask:
                        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
                    opcode = first & 15
                    if opcode == 8:
                        raise RuntimeError("Chrome CDP 在刷新确认前关闭")
                    if opcode == 9:
                        send_frame(payload, 10)
                        continue
                    if opcode not in (0, 1):
                        continue
                    message.extend(payload)
                    if not first & 128:
                        continue
                    reply = json.loads(message)
                    message.clear()
                    if reply.get("id") == 1:
                        if "error" in reply:
                            raise RuntimeError("Chrome CDP 拒绝刷新请求")
                        return {"ok": True, "reloaded": True, "url": target.get("url", "")}
                raise RuntimeError("Chrome CDP 刷新确认超时")
        except Exception as exc:
            return {"ok": False, "reloaded": False, "error": f"Chrome CDP 热刷新不可用: {exc}"}

    def _build_ffmpeg_cmd(self, display_num: int, bitrate_k: int, fps: int, output_target: str, duration_s: int | None = None) -> list[str]:
        gop = fps * 2
        bufsize = bitrate_k * 2
        cmd = [
            "ffmpeg",
            "-y",
            "-hide_banner",
            "-loglevel", "info",
            "-init_hw_device", f"vaapi=va:{VAAPI_DEVICE}",
            "-filter_hw_device", "va",
            "-f", "x11grab",
            "-draw_mouse", "0",
            "-framerate", str(fps),
            "-video_size", "1920x1080",
            "-i", f":{display_num}.0+0,0",
            "-f", "pulse",
            "-ac", "2",
            "-ar", "48000",
            "-i", f"{SINK_NAME}.monitor",
            "-vf", "format=nv12,hwupload",
            "-c:v", "h264_vaapi",
            "-profile:v", "high",
            "-rc_mode", "CBR",
            "-b:v", f"{bitrate_k}k",
            "-maxrate", f"{bitrate_k}k",
            "-bufsize", f"{bufsize}k",
            "-g", str(gop),
            "-bf", "0",
            "-c:a", "aac",
            "-b:a", "160k",
            "-ar", "48000",
            "-ac", "2",
        ]
        if duration_s is not None:
            cmd += ["-t", str(duration_s)]
        cmd += ["-f", "flv", "-flvflags", "no_duration_filesize", output_target]
        return cmd

    def _parse_ffmpeg_line(self, line: str, secret: str) -> None:
        clean = line.replace(secret, "****") if secret else line
        m_fps = re.search(r"fps=\s*([\d.]+)", clean)
        m_br = re.search(r"bitrate=\s*([\d.]+\s*\w+/s)", clean)
        m_tm = re.search(r"time=\s*(\d+:\d+:\d+(?:\.\d+)?)", clean)
        m_sp = re.search(r"speed=\s*([\d.]+x)", clean)
        with self.lock:
            if m_fps:
                self.stats["fps"] = m_fps.group(1)
            if m_br:
                self.stats["bitrate"] = m_br.group(1)
            if m_tm:
                self.stats["time"] = m_tm.group(1)
            if m_sp:
                self.stats["speed"] = m_sp.group(1)
            if any(k in clean.lower() for k in ("error", "failed", "refused", "broken pipe", "input/output")):
                self.last_error = clean.strip()[:180]

    def _run_loop(self, rtmp_url: str, secret: str, bitrate_k: int, fps: int, page_url: str) -> None:
        try:
            self._ensure_virtual_sink()
            display_num = self._start_display_and_chrome(page_url)
            while not self.stop_requested:
                # Ensure Chrome is still alive
                if self._chrome and self._chrome.poll() is not None:
                    self._kill_proc(self._xvfb)
                    display_num = self._start_display_and_chrome(page_url)

                cmd = self._build_ffmpeg_cmd(display_num, bitrate_k, fps, rtmp_url)
                self._ffmpeg = subprocess.Popen(
                    cmd,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    text=True,
                    bufsize=1,
                )
                assert self._ffmpeg.stderr is not None
                for raw_line in self._ffmpeg.stderr:
                    if self.stop_requested:
                        break
                    for part in raw_line.replace("\r", "\n").splitlines():
                        if part.strip():
                            self._parse_ffmpeg_line(part, secret)
                code = self._ffmpeg.wait()
                self._ffmpeg = None
                if self.stop_requested:
                    break
                with self.lock:
                    self.restarts += 1
                    if not self.last_error:
                        self.last_error = f"推流中断 (exit={code})，3 秒后自动重连…"
                for _ in range(30):
                    if self.stop_requested:
                        break
                    time.sleep(0.1)
        except Exception as exc:
            with self.lock:
                self.last_error = str(exc)[:180]
        finally:
            self._kill_proc(self._ffmpeg)
            self._kill_proc(self._chrome)
            self._kill_proc(self._xvfb)
            self._ffmpeg = None
            self._chrome = None
            self._xvfb = None
            self._cleanup_virtual_sink()
            with self.lock:
                self.running = False
                self.started_at = 0.0

    def start(self, patch: dict | None = None) -> dict:
        if patch:
            self.update_config(patch)
        with self.lock:
            if self.running:
                return self.status_unlocked()
            server = self.config.get("rtmp_server", "").strip()
            key = self.config.get("stream_key", "").strip()
            if not server or not server.startswith(("rtmp://", "rtmps://")):
                raise ValueError("请输入正确的 B站 RTMP 服务器地址（以 rtmp:// 开头）")
            if not key and "/live-bvc/" in server and server.rstrip("/").endswith("live-bvc"):
                raise ValueError("请输入 B站 串流密钥 / 推流码")
            rtmp_url = _join_rtmp(server, key)
            bitrate_k = int(self.config.get("bitrate_k", 4500))
            fps = int(self.config.get("fps", 30))
            page_url = self.config.get("page_url", "http://127.0.0.1:8787/bilibili")

            self.stop_requested = False
            self.running = True
            self.started_at = time.time()
            self.restarts = 0
            self.last_error = ""
            self.stats = {"fps": "启动中", "bitrate": "", "time": "00:00:00", "speed": "", "encoder": "h264_vaapi (Radeon 780M)"}
            self._worker = threading.Thread(
                target=self._run_loop,
                args=(rtmp_url, key, bitrate_k, fps, page_url),
                daemon=True,
                name="goldbach-vaapi-streamer",
            )
            self._worker.start()
            return self.status_unlocked()

    def stop(self) -> dict:
        with self.lock:
            self.stop_requested = True
            ff, ch, xv = self._ffmpeg, self._chrome, self._xvfb
        self._kill_proc(ff)
        self._kill_proc(ch)
        self._kill_proc(xv)
        worker = self._worker
        if worker and worker.is_alive():
            worker.join(timeout=4.0)
        self._cleanup_virtual_sink()
        with self.lock:
            self.running = False
            self.started_at = 0.0
            return self.status_unlocked()

    def selftest(self, out_path: str = "/tmp/goldbach-vaapi-selftest.flv", duration_s: int = 3) -> dict:
        """Record a short local FLV via Xvfb + Chrome + virtual sink + 780M VAAPI without pushing RTMP."""
        with self.lock:
            if self.running:
                raise RuntimeError("正在推流中，请先停止推流再自检")
            bitrate_k = int(self.config.get("bitrate_k", 4500))
            fps = int(self.config.get("fps", 30))
            page_url = self.config.get("page_url", "http://127.0.0.1:8787/bilibili")

        try:
            self._ensure_virtual_sink()
            display_num = self._start_display_and_chrome(page_url)
            cmd = self._build_ffmpeg_cmd(display_num, bitrate_k, fps, out_path, duration_s=duration_s)
            res = subprocess.run(cmd, capture_output=True, text=True, timeout=25)
            if res.returncode != 0:
                raise RuntimeError((res.stderr or "")[-400:])
            probe = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,sample_rate,channels", "-of", "json", out_path],
                capture_output=True,
                text=True,
                timeout=10,
            )
            info = json.loads(probe.stdout or "{}")
            size = Path(out_path).stat().st_size if Path(out_path).exists() else 0
            return {"ok": True, "file": out_path, "bytes": size, "streams": info.get("streams", [])}
        finally:
            self._kill_proc(self._chrome)
            self._kill_proc(self._xvfb)
            self._chrome = None
            self._xvfb = None
            self._cleanup_virtual_sink()
