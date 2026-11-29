"""MINIMAX V4 livestream stage. Python 3.9+, standard library only."""
import argparse
import array
import io
import json
import math
import re
import sys
import threading
import time
import uuid
import wave
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

HTML = Path(__file__).with_name("Studio.html")
LIMIT = 16 * 1024 * 1024
POSE = {"chat":"read","thinking":"think","listening":"listen","follow":"follow","gift":"gift","away":"away","closing":"end","idle":"idle","answer.start":"speak"}
HOLD = {"read":2.0,"follow":3.2,"gift":3.7}

def envelope(data):
    with wave.open(io.BytesIO(data), "rb") as w:
        channels, width, rate, count = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        if channels not in (1,2) or width != 2 or not 8000 <= rate <= 96000 or not 0 < count <= 180*rate or w.getcomptype() != "NONE":
            raise ValueError("需要 16 位 PCM WAV，单声道或双声道，8–96 kHz，最长 180 秒。")
        buf = w.readframes(count)
        if len(buf) != count*channels*width: raise ValueError("WAV 音频数据不完整。")
    samples = array.array("h"); samples.frombytes(buf)
    if sys.byteorder != "little": samples.byteswap()
    block = max(1,round(rate/40))*channels
    levels=[]
    for i in range(0,len(samples),block):
        v=samples[i:i+block]
        rms=math.sqrt(sum(x*x for x in v)/len(v))/32768
        levels.append(round(min(1,max(0,(rms-.009)*7.2))**.67,3))
    return count/rate, block/channels/rate, levels

class Stage:
    def __init__(self):
        self.lock=threading.RLock(); self.pending=deque(maxlen=8); self.serial=0; self.audio=None; self.set("idle")
    def set(self,pose,caption="",turn="",duration=0,clip=None,demo=False):
        self.serial+=1; self.pose=pose; self.start=time.monotonic(); self.caption=caption; self.turn=turn
        self.duration=duration; self.audio=clip; self.level=0.; self.at=0.; self.demo=demo
    def finish(self):
        if self.pending:
            kind,caption=self.pending.popleft(); self.set(POSE[kind],caption,duration=HOLD.get(POSE[kind],0))
        else: self.set("idle")
    def update(self):
        if self.duration and time.monotonic()-self.start>=self.duration:
            if self.pose=="read": self.set("think",self.caption)
            else:self.finish()
    def dispatch(self,e):
        if not isinstance(e,dict):raise ValueError("事件必须是 JSON 对象。")
        kind=e.get("type")
        if not isinstance(kind,str) or kind not in {*POSE,"answer.level","answer.end"}:raise ValueError("未知事件类型。")
        cap=str(e.get("caption",""))[:180]; turn=str(e.get("turn",""))[:100]
        with self.lock:
            self.update()
            if kind in ("answer.level","answer.end"):
                if self.pose!="speak" or (self.turn and self.turn!=turn):return "stale"
                if kind=="answer.level":
                    level=e.get("level")
                    if not isinstance(level,(int,float)) or not math.isfinite(level) or not 0<=level<=1:raise ValueError("level 应在 0 到 1 之间。")
                    self.level=level;self.at=time.monotonic()
                else:self.finish()
                return "accepted"
            if self.pose in ("away","end") and kind not in ("idle","away","closing") and e.get("manual") is not True:
                return "paused"
            if self.pose=="speak" and kind in ("gift","follow","chat"):
                if len(self.pending)==self.pending.maxlen:return "queue_full"
                self.pending.append((kind,cap));return "queued"
            if kind in ("away","closing","idle"):self.pending.clear()
            if kind=="answer.start":
                demo=e.get("demo") is True
                self.set("speak",cap,turn,duration=3.8 if demo else 180,demo=demo)
            else:self.set(POSE[kind],cap,duration=HOLD.get(POSE[kind],0))
            return "accepted"
    def upload(self,data,manual=False):
        duration,step,levels=envelope(data);key=uuid.uuid4().hex
        with self.lock:
            self.update()
            if self.pose in ("away","end") and not manual: return None
            self.set("speak",turn=key,duration=duration+.12,clip=(key,data,step,levels))
        return key
    def snapshot(self):
        with self.lock:
            self.update();elapsed=time.monotonic()-self.start;level=None
            if self.pose=="speak":
                if self.audio:
                    _,_,step,levels=self.audio;i=int(elapsed/step);level=levels[i] if i<len(levels) else 0
                elif self.demo:level=.12+.75*abs(math.sin(elapsed*4.2)*math.cos(elapsed*1.1))
                else:level=self.level*max(0,1-max(0,time.monotonic()-self.at-.12)*5)
            return dict(state=self.pose,caption=self.caption,serial=self.serial,elapsed=round(elapsed,3),level=level,
                        clip=self.audio[0] if self.audio else "",turn=self.turn,queued=len(self.pending),demo=self.demo)

class Handler(BaseHTTPRequestHandler):
    protocol_version="HTTP/1.0"
    def reply(self,code,kind,data):
        self.send_response(code);self.send_header("Content-Type",kind);self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store");self.send_header("X-Content-Type-Options","nosniff");self.end_headers()
        try:self.wfile.write(data)
        except (BrokenPipeError,ConnectionResetError):pass
    def obj(self,n,data):self.reply(n,"application/json; charset=utf-8",json.dumps(data,ensure_ascii=False).encode())
    def allowed(self):
        port=self.server.server_port; hosts={f"127.0.0.1:{port}",f"localhost:{port}"}
        if self.headers.get("Host","") not in hosts:return False
        origin=self.headers.get("Origin");return origin is None or origin in {"http://"+h for h in hosts}
    def do_GET(self):
        if not self.allowed():return self.obj(403,{"error":"仅支持本机访问。"})
        path=urlsplit(self.path).path
        stage=self.server.stage
        if path in ("/","/obs","/Studio.html"):return self.reply(200,"text/html; charset=utf-8",self.server.page)
        if path=="/api/state":return self.obj(200,stage.snapshot())
        if re.fullmatch(r"/audio/[a-f0-9]{32}\.wav",path):
            with stage.lock:clip=stage.audio
            if clip and path=="/audio/"+clip[0]+".wav":return self.reply(200,"audio/wav",clip[1])
        return self.obj(404,{"error":"未找到。"})
    def do_POST(self):
        if not self.allowed():return self.obj(403,{"error":"仅支持本机访问。"})
        path=urlsplit(self.path).path;typ=self.headers.get("Content-Type","").split(";")[0]
        if path not in ("/api/event","/api/tts"):return self.obj(404,{"error":"未找到。"})
        if typ not in (("application/json",) if path=="/api/event" else ("audio/wav","audio/x-wav")):return self.obj(415,{"error":"不支持的 Content-Type。"})
        try:
            size=int(self.headers.get("Content-Length","-1"))
            if not 0<size<=(8192 if path=="/api/event" else LIMIT):return self.obj(413,{"error":"无效的内容长度。"})
            self.connection.settimeout(8);data=self.rfile.read(size)
            if len(data)!=size:raise ValueError("请求体不完整。")
            if path=="/api/tts":
                manual=parse_qs(urlsplit(self.path).query).get("manual")==["1"]
                key=self.server.stage.upload(data,manual)
                return self.obj(200,{"turn":key,"result":"accepted"} if key else {"result":"paused"})
            result=self.server.stage.dispatch(json.loads(data))
            return self.obj(429 if result=="queue_full" else 200,{"result":result})
        except (ValueError,EOFError,wave.Error,OSError) as ex:return self.obj(400,{"error":str(ex) or "音频或事件无效。"})
    def log_message(self,fmt,*args):pass

def main():
    parser=argparse.ArgumentParser();parser.add_argument("--port",type=int,default=8765);args=parser.parse_args()
    if not HTML.is_file():raise SystemExit("请将 Studio.html 和 live_server.py 放在同一目录。")
    server=ThreadingHTTPServer(("127.0.0.1",args.port),Handler);server.stage=Stage();server.page=HTML.read_bytes()
    print(f"控制页 http://127.0.0.1:{server.server_port}/\n透明画面 http://127.0.0.1:{server.server_port}/obs\n按 Ctrl+C 退出。",flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:server.server_close()
if __name__=="__main__":main()
