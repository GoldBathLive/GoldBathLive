"""推送直播事件，或把已有 WAV 交给人物播放。先运行同目录上一级的 live_server.py。"""
import argparse
import json
from pathlib import Path
from urllib.request import ProxyHandler, Request, build_opener


class LiveHost:
    def __init__(self, port=8765):
        self.base = f"http://127.0.0.1:{port}"
        self.http = build_opener(ProxyHandler({}))

    def post(self, path, body, media_type):
        req = Request(self.base + path, data=body, headers={"Content-Type": media_type})
        with self.http.open(req, timeout=15) as response:
            return json.load(response)

    def event(self, kind, **fields):
        data = json.dumps({"type": kind, **fields}, ensure_ascii=False).encode("utf-8")
        return self.post("/api/event", data, "application/json")

    def speak_wav(self, path):
        return self.post("/api/tts", Path(path).read_bytes(), "audio/wav")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="向本机 AI 主播发送一个事件或一段语音")
    parser.add_argument("event", choices=["chat", "thinking", "listening", "follow", "gift", "away", "closing", "idle", "answer.start", "answer.level", "answer.end", "wav"])
    parser.add_argument("--caption", default="", help="画面字幕")
    parser.add_argument("--turn", default="", help="本轮发言 ID，如 t1")
    parser.add_argument("--level", type=float, help="当前实际音量，0 到 1")
    parser.add_argument("--file", type=Path, help="16 位 PCM WAV")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    host = LiveHost(args.port)
    if args.event == "wav":
        if not args.file: parser.error("wav 需要 --file 指定文件")
        result = host.speak_wav(args.file)
    else:
        fields = {"caption": args.caption, "turn": args.turn}
        if args.level is not None: fields["level"] = args.level
        result = host.event(args.event, **fields)
    print(json.dumps(result, ensure_ascii=False))
