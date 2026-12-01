import base64
import hashlib
import io
import json
import socket
import struct
import threading
import unittest
from unittest.mock import Mock, patch

import serve
from streamer.manager import StreamManager


class ControlsTests(unittest.TestCase):
    def setUp(self):
        with patch.object(serve.LiveHub, '_load_history'):
            self.hub = serve.LiveHub(['http://example.invalid'])

    def test_scene_validation_and_monotonic_preview(self):
        self.assertEqual(self.hub.controls['scene_mode'], 'auto')
        for mode in ('auto', 'overview', 'roadmap', 'breakthrough'):
            self.assertEqual(self.hub.update_controls({'scene_mode': mode})['scene_mode'], mode)
        for bad in ('unknown', None, {}, [], 10):
            self.assertEqual(self.hub.update_controls({'scene_mode': bad})['scene_mode'], 'breakthrough')
        self.assertEqual(self.hub.update_controls({'breakthrough_seq': -99})['breakthrough_seq'], 0)
        self.assertEqual(self.hub.update_controls({'trigger_breakthrough': True})['breakthrough_seq'], 1)
        self.assertEqual(self.hub.update_controls({'trigger_breakthrough': True})['breakthrough_seq'], 2)

    def test_breakthrough_receives_cached_statement_without_extra_requests(self):
        self.hub._remember_lemma({"id": "lemma", "plain_statement": {"zh": "引理"}, "statement": "theorem demo : True := by trivial", "points": 45})
        records = [{"lemma_id": "lemma", "verdict": "ACCEPTED"}]
        self.hub._attach_plain_titles(records, include_statement=True)
        self.assertEqual(records[0]["points"], 45)
        self.assertIn("theorem demo", records[0]["statement"])

    def test_reload_route_dispatches_only_reload(self):
        streamer = Mock()
        streamer.reload_page.return_value = {'ok': True, 'reloaded': True, 'url': 'about:blank'}
        handler = serve.make_handler(self.hub, streamer)
        response = Mock()
        response.path = '/api/stream/reload'
        response.headers = {'Content-Length': '0'}
        response.rfile = io.BytesIO()
        handler.do_POST(response)
        streamer.reload_page.assert_called_once_with()
        self.assertEqual([c[0] for c in streamer.method_calls], ['reload_page'])
        self.assertEqual(json.loads(response._send_bytes.call_args.args[1])['reloaded'], True)


class ReloadTests(unittest.TestCase):
    def setUp(self):
        # Never load on-disk credentials or launch streaming processes in tests.
        self.manager = StreamManager.__new__(StreamManager)
        self.manager.config = {'page_url': 'http://127.0.0.1:8787/bilibili'}
        self.manager._ffmpeg = Mock()
        self.manager._xvfb = Mock()
        self.target = {'type': 'page', 'url': self.manager.config['page_url'], 'webSocketDebuggerUrl': 'ws://127.0.0.1:9222/devtools/page/test'}

    def opener(self, targets):
        opener = Mock()
        opener.open.return_value = io.BytesIO(json.dumps(targets).encode())
        return opener

    def test_cdp_unavailable_or_no_page_is_graceful(self):
        with patch('streamer.manager.urllib.request.build_opener', side_effect=OSError('not listening')):
            result = self.manager.reload_page()
            self.assertFalse(result['ok'])
            self.assertIn('not listening', result['error'])
        with patch('streamer.manager.urllib.request.build_opener', return_value=self.opener([])):
            self.assertFalse(self.manager.reload_page()['reloaded'])
        self.manager._ffmpeg.assert_not_called()
        self.manager._xvfb.assert_not_called()

    def test_loopback_websocket_masks_command_and_waits_for_ack(self):
        client, server = socket.socketpair()
        received, errors = [], []
        def exact(n):
            data = b''
            while len(data) < n:
                chunk = server.recv(n - len(data))
                if not chunk:
                    raise EOFError()
                data += chunk
            return data
        def peer():
            try:
                server.settimeout(3)
                header = b''
                while not header.endswith(b'\r\n\r\n'):
                    header += exact(1)
                key = next(line.split(b': ', 1)[1] for line in header.split(b'\r\n') if line.startswith(b'Sec-WebSocket-Key:'))
                accept = base64.b64encode(hashlib.sha1(key + b'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest())
                response = b'HTTP/1.1 101 Switching Protocols\r\nSec-WebSocket-Accept: ' + accept + b'\r\n\r\n'
                # Deliberately split the handshake across TCP reads.
                for byte in response:
                    server.sendall(bytes([byte]))
                first, size = exact(2)
                self.assertEqual(first, 0x81)
                self.assertTrue(size & 128)
                size &= 127
                if size == 126:
                    size = struct.unpack('!H', exact(2))[0]
                mask = exact(4)
                body = exact(size)
                received.append(json.loads(bytes(b ^ mask[i % 4] for i, b in enumerate(body))))
                event = b'{"method":"Page.frameStartedLoading"}'
                reply = b'{"id":1,"result":{}}'
                server.sendall(bytes([0x81, len(event)]) + event + bytes([0x81, len(reply)]) + reply)
            except Exception as exc:
                errors.append(exc)
            finally:
                server.close()
        thread = threading.Thread(target=peer)
        thread.start()
        with patch('streamer.manager.urllib.request.build_opener', return_value=self.opener([self.target])), patch('streamer.manager.socket.create_connection', return_value=client):
            result = self.manager.reload_page()
        thread.join(4)
        self.assertFalse(errors, errors)
        self.assertTrue(result['ok'], result)
        self.assertEqual(received, [{'id': 1, 'method': 'Page.reload', 'params': {'ignoreCache': True}}])
        self.assertEqual(self.manager._ffmpeg.mock_calls, [])
        self.assertEqual(self.manager._xvfb.mock_calls, [])

    def test_untrusted_debugger_address_and_bad_handshake(self):
        target = {**self.target, 'webSocketDebuggerUrl': 'ws://example.invalid:9222/page'}
        with patch('streamer.manager.urllib.request.build_opener', return_value=self.opener([target])), patch('streamer.manager.socket.create_connection') as connect:
            self.assertFalse(self.manager.reload_page()['ok'])
            connect.assert_not_called()
        fake = Mock()
        fake.__enter__ = Mock(return_value=fake)
        fake.__exit__ = Mock(return_value=False)
        fake.recv.side_effect = [bytes([b]) for b in b'HTTP/1.1 403 Forbidden\r\n\r\n']
        with patch('streamer.manager.urllib.request.build_opener', return_value=self.opener([self.target])), patch('streamer.manager.socket.create_connection', return_value=fake):
            self.assertIn('握手失败', self.manager.reload_page()['error'])
