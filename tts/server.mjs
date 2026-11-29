/* ============================================================
   edge-tts 本地语音服务（微软 Edge 在线朗读，无需密钥）
   ------------------------------------------------------------
   启动：  node tts/server.mjs
   环境变量：
     TTS_PORT    监听端口（默认 8790，只绑 127.0.0.1）
     TTS_VOICE   默认音色（默认 zh-CN-XiaoxiaoNeural）
   接口：
     GET  /health                → {"ok":true}
     POST /tts  {text,voice,rate} → audio/mpeg
   serve.py 会把 /api/tts 代理到这里；服务没起时页面自动回落到浏览器语音。
   ============================================================ */

import http from 'node:http';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const PORT = Number(process.env.TTS_PORT || 8790);
const DEFAULT_VOICE = process.env.TTS_VOICE || 'zh-CN-XiaoxiaoNeural';
const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const MAX_CHARS = 400;
const TIMEOUT_MS = 12000;

let busy = false;

function synth(text, voice, rate) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('合成超时')), TIMEOUT_MS);
    (async () => {
      try {
        const tts = new MsEdgeTTS();
        await tts.setMetadata(voice || DEFAULT_VOICE, FORMAT);
        const prosody = rate ? { rate } : undefined;
        const { audioStream } = tts.toStream(text, prosody);
        const chunks = [];
        audioStream.on('data', (d) => chunks.push(d));
        audioStream.on('end', () => {
          clearTimeout(timer);
          const buf = Buffer.concat(chunks);
          if (!buf.length) reject(new Error('未返回音频'));
          else resolve(buf);
        });
        audioStream.on('error', (e) => { clearTimeout(timer); reject(e); });
      } catch (e) {
        clearTimeout(timer);
        reject(e);
      }
    })();
  });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 8192) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = (req.url || '').split('?')[0];
  if (req.method === 'GET' && url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, voice: DEFAULT_VOICE }));
    return;
  }
  if (req.method !== 'POST' || url !== '/tts') {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'not found' }));
    return;
  }
  if (busy) { // 同一时刻只合成一条，避免抢占
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'busy' }));
    return;
  }
  let body;
  try { body = await readJson(req); } catch (_) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'bad json' }));
    return;
  }
  const text = String(body.text || '').trim().slice(0, MAX_CHARS);
  if (!text) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'empty text' }));
    return;
  }
  busy = true;
  try {
    const buf = await synth(text, body.voice, body.rate);
    res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
    res.end(buf);
  } catch (e) {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e?.message || e).slice(0, 160) }));
  } finally {
    busy = false;
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[tts] edge-tts 服务已启动 http://127.0.0.1:${PORT}  默认音色 ${DEFAULT_VOICE}`);
});
