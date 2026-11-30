"""Bounded memory + atomic 24h disk cache. Only official avatar hosts are fetched."""
import hashlib
import json
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

CACHE = Path(__file__).resolve().parents[1] / 'cache/avatars'
POOL = ThreadPoolExecutor(max_workers=4, thread_name_prefix='avatars')
MEM = {}
PENDING = set()
LOCK = threading.Lock()
TTL = 86400

class AvatarRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not allowed(newurl):
            raise ValueError('invalid avatar redirect')
        return super().redirect_request(req, fp, code, msg, headers, newurl)

def allowed(url):
    try:
        p = urllib.parse.urlparse(url)
        port = p.port
    except ValueError:
        return False
    host = p.hostname or ''
    return p.scheme == 'https' and not p.username and port in (None,443) and (host == 'github.com' or host.endswith('.githubusercontent.com') or host == 'picx.zhimg.com' or host.endswith('.zhimg.com'))

def get_avatar(handle='', zh=''):
    handle = str(handle).strip()[:80]
    zh = str(zh) if allowed(str(zh)) and '.zhimg.com' in (urllib.parse.urlparse(str(zh)).hostname or '') else ''
    key = hashlib.sha256((handle+'\n'+zh).encode()).hexdigest()
    now = time.time()
    with LOCK:
        hit = MEM.get(key)
        if hit and now-hit[0] < TTL: return hit[1:]
    target = CACHE / (key+'.json')
    try:
        if now-target.stat().st_mtime < TTL:
            import base64
            obj=json.loads(target.read_text()); result=(base64.b64decode(obj['data']),obj['mime'])
            with LOCK:
                if len(MEM)>=512: MEM.pop(next(iter(MEM)))
                MEM[key]=(target.stat().st_mtime,*result)
            return result
    except (OSError,ValueError,KeyError): pass
    urls = ([zh] if zh else []) + ([f'https://github.com/{urllib.parse.quote(handle, safe="")}.png?size=64'] if handle else [])
    for url in urls:
        try:
            req=urllib.request.Request(url,headers={'User-Agent':'Goldbach-Live/1.0','Accept':'image/*'})
            with urllib.request.build_opener(AvatarRedirect).open(req,timeout=4) as r:
                mime=r.headers.get_content_type(); data=r.read(1024*1024+1)
                if mime not in ('image/png','image/jpeg','image/webp','image/gif') or len(data)>1024*1024: continue
            import base64
            CACHE.mkdir(parents=True,exist_ok=True)
            temp=target.with_suffix(f'.{threading.get_ident()}.tmp')
            temp.write_text(json.dumps({'mime':mime,'data':base64.b64encode(data).decode()})); temp.replace(target)
            with LOCK:
                if len(MEM)>=512: MEM.pop(next(iter(MEM)))
                MEM[key]=(now,data,mime)
            return data,mime
        except Exception: continue
    # A short-lived in-memory fallback prevents repeated failed external requests.
    result=(b'<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="32" fill="#d6c8af"/><text x="32" y="43" text-anchor="middle" font-size="32" fill="#fff">?</text></svg>','image/svg+xml')
    with LOCK: MEM[key]=(now-TTL+60,*result)
    return result

def prewarm(rankings):
    for mode in ('hour','all_time'):
        for row in rankings.get(mode,[])[:20]:
            handle=row.get('handle',''); zh=(row.get('zhihu') or {}).get('avatar_url','')
            key=(handle,zh)
            with LOCK:
                if key in PENDING: continue
                PENDING.add(key)
            def run(key=key):
                try: get_avatar(*key)
                finally:
                    with LOCK: PENDING.discard(key)
            POOL.submit(run)
