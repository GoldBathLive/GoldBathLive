import io
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
import serve
from tools import avatar_cache

class Response:
    def __init__(self, headers=None):
        self.wfile=io.BytesIO();self.rfile=io.BytesIO();self.headers=headers or {};self.command='GET';self.status=None;self.sent={}
    def send_response(self,code):self.status=code
    def send_header(self,k,v):self.sent[k]=v
    def end_headers(self):pass

class CacheTests(unittest.TestCase):
    def test_asset_etag_304_and_invalidation(self):
        handler=serve.make_handler(None)
        with tempfile.TemporaryDirectory() as d, patch.object(serve,'ASSETS_DIR',Path(d)):
            p=Path(d)/'test.svg';p.write_text('<svg/>')
            r=Response();r._send_bytes=lambda *a,**k:None
            handler._send_file(r,p)
            self.assertEqual(r.status,200);self.assertEqual(r.sent['Cache-Control'],'public, max-age=86400')
            etag=r.sent['ETag'];self.assertEqual(r.wfile.getvalue(),b'<svg/>')
            cached=Response({'If-None-Match':etag});handler._send_file(cached,p)
            self.assertEqual(cached.status,304);self.assertEqual(cached.wfile.getvalue(),b'')
            p.write_text('<svg>new</svg>');changed=Response({'If-None-Match':etag});handler._send_file(changed,p)
            self.assertEqual(changed.status,200);self.assertNotEqual(changed.sent['ETag'],etag)
    def test_disk_and_memory_avatar_cache_and_host_filter(self):
        with tempfile.TemporaryDirectory() as d, patch.object(avatar_cache,'CACHE',Path(d)), patch.object(avatar_cache,'MEM',{}):
            class Headers:
                def get_content_type(self):return 'image/png'
            class Remote:
                headers=Headers()
                def __enter__(self):return self
                def __exit__(self,*args):pass
                def read(self,*args):return b'png-test'
            class Opener:
                def open(self,*args,**kwargs):return Remote()
            with patch.object(avatar_cache.urllib.request,'build_opener',return_value=Opener()) as opener:
                first=avatar_cache.get_avatar('demo','https://pic1.zhimg.com/a.png')
                self.assertEqual(first,(b'png-test','image/png'))
                self.assertEqual(avatar_cache.get_avatar('demo','https://pic1.zhimg.com/a.png'),first)
                self.assertEqual(opener.call_count,1)
                avatar_cache.MEM.clear()
                self.assertEqual(avatar_cache.get_avatar('demo','https://pic1.zhimg.com/a.png'),first)
                self.assertEqual(opener.call_count,1)
            self.assertEqual(len(list(Path(d).glob('*.json'))),1)
        for url in ['http://pic1.zhimg.com/a','https://localhost/a','https://github.com.evil.test/a','https://pic1.zhimg.com:444/a']:
            self.assertFalse(avatar_cache.allowed(url))

if __name__=='__main__': unittest.main()
