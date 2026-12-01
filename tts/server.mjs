/* ============================================================
   AI 主播语音服务：阿里百炼 CosyVoice v3.5 Flash（主引擎） + Edge-TTS（兜底）
   ------------------------------------------------------------
   接口：
     GET  /health         服务健康与当前引擎状态
     GET  /config         安全配置视图（不返回明文 API Key）
     POST /config         保存百炼 API Key / 模型 / 音色 / 语气指令（本地 0600 存储）
     POST /design-voice   调用百炼声音设计 API 为 cosyvoice-v3.5-flash 一键生成拉普拉斯专属音色
     POST /test           强制直测当前引擎并返回试听音频 + 延迟
     POST /tts            合成完整 MP3（LRU 缓存命中 <1ms）
     GET  /tts-stream     流式 MP3 输出
   ============================================================ */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { LRUCache } from 'lru-cache';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.TTS_PORT || 8790);
const DEFAULT_VOICE = process.env.TTS_VOICE || 'zh-CN-XiaoxiaoNeural';
const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const MAX_CHARS = 400;
const TIMEOUT_MS = 12000;
const CACHE_LIMIT = 500;
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
const DISK_CACHE_DIR = process.env.TTS_CACHE_DIR || path.resolve(__dirname, '../cache/tts');
const DISK_CACHE_MAX_BYTES = Number(process.env.TTS_DISK_CACHE_MAX_MB || 500) * 1024 * 1024;
const CONFIG_PATH = process.env.TTS_CONFIG_PATH || path.join(__dirname, 'tts_config.json');

const DEFAULT_INSTRUCTION = '温柔知性、专业克制、咬字清晰、自然亲切的数学科普直播女主播语气';
const MOOD_PRESETS = {
  happy: { instruction: '开心明快、带温柔笑意、真诚亲切的年轻女主播语气', rate: 1.08 },
  playful: { instruction: '轻松俏皮、带一点可爱幽默感的年轻中文女主播语气', rate: 1.08 },
  curious: { instruction: '充满好奇心、轻快生动、娓娓道来的数学科普女主播语气', rate: 1.05 },
  focused: { instruction: '沉稳知性、条理清晰、温柔克制的数学讲解女主播语气', rate: 1.02 },
  warm: { instruction: DEFAULT_INSTRUCTION, rate: 1.05 },
};
const DEFAULT_VOICE_PROMPT = '温柔知性、清澈柔和的年轻中文女主播声音，语速适中，咬字清晰有学术气质，带一点点亲切微笑感，适合数学科普与AI协作演播室直播。';
const DEFAULT_PREVIEW_TEXT = '大家好，我是拉普拉斯，欢迎来到哥德巴赫猜想协作演播室，一起交给 Lean 4 逐行较真。';

const audioCache = new LRUCache({
  max: CACHE_LIMIT,
  maxSize: CACHE_MAX_BYTES,
  sizeCalculation: buf => Math.max(1, buf?.length || 1),
});
let diskWrites = 0;
try { fs.mkdirSync(DISK_CACHE_DIR, { recursive: true }); } catch (_) {}
const clients = new Map(); // voice -> { tts, lastUsed }
let queueTail = Promise.resolve();
let pendingCount = 0;
let lastError = '';

function loadConfig() {
  const base = {
    provider: 'bailian',
    api_key: String(process.env.DASHSCOPE_API_KEY || '').trim(),
    model: 'cosyvoice-v3.5-flash',
    voice: '',
    ws_url: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    instruction: DEFAULT_INSTRUCTION,
    rate: 1.05,
  };
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      const saved = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'));
      if (saved && typeof saved === 'object') {
        Object.assign(base, saved);
      }
    }
  } catch (_) {}
  return base;
}

let ttsConfig = loadConfig();

function saveConfig(next) {
  ttsConfig = next;
  try {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(ttsConfig, null, 2), { mode: 0o600 });
  } catch (_) {}
}

function maskKey(k) {
  const s = String(k || '').trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 5)}****${s.slice(-4)}`;
}

function publicConfig() {
  const activeEngine = (ttsConfig.provider === 'bailian' && ttsConfig.api_key && (ttsConfig.voice || !String(ttsConfig.model).includes('v3.5')))
    ? 'bailian'
    : 'edge';
  return {
    ok: true,
    provider: ttsConfig.provider,
    active_engine: activeEngine,
    configured: Boolean(ttsConfig.api_key),
    masked_key: maskKey(ttsConfig.api_key),
    model: ttsConfig.model,
    voice: ttsConfig.voice,
    ws_url: ttsConfig.ws_url,
    instruction: ttsConfig.instruction,
    rate: ttsConfig.rate,
    last_error: lastError,
    cached: audioCache.size,
  };
}

function diskPath(key) {
  const hash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  return path.join(DISK_CACHE_DIR, `${hash}.mp3`);
}

function pruneDiskCache() {
  try {
    const entries = fs.readdirSync(DISK_CACHE_DIR)
      .filter(f => f.endsWith('.mp3'))
      .map(f => {
        const p = path.join(DISK_CACHE_DIR, f);
        try {
          const st = fs.statSync(p);
          return { p, size: st.size, mtime: st.mtimeMs };
        } catch (_) { return null; }
      })
      .filter(Boolean)
      .sort((a, b) => a.mtime - b.mtime);
    let total = entries.reduce((s, e) => s + e.size, 0);
    for (const e of entries) {
      if (total <= DISK_CACHE_MAX_BYTES) break;
      try { fs.unlinkSync(e.p); total -= e.size; } catch (_) {}
    }
  } catch (_) {}
}

function cacheGet(key) {
  const mem = audioCache.get(key);
  if (mem) return mem;
  const p = diskPath(key);
  try {
    if (fs.existsSync(p)) {
      const buf = fs.readFileSync(p);
      if (buf.length > 128) {
        const now = new Date();
        try { fs.utimesSync(p, now, now); } catch (_) {}
        audioCache.set(key, buf);
        return buf;
      }
    }
  } catch (_) {}
  return null;
}

function cacheSet(key, buf) {
  if (!buf || !buf.length) return;
  audioCache.set(key, buf);
  try {
    fs.mkdirSync(DISK_CACHE_DIR, { recursive: true });
    const p = diskPath(key);
    const tmp = `${p}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, p);
    if (++diskWrites % 40 === 0) pruneDiskCache();
  } catch (_) {}
}

function dropClient(voice) {
  const entry = clients.get(voice);
  if (!entry) return;
  clients.delete(voice);
  try { entry.tts?.close?.(); } catch (_) {}
}

async function getClient(voice) {
  const v = voice || DEFAULT_VOICE;
  const existing = clients.get(v);
  // Refresh idle WebSockets older than 18s proactively to avoid Azure idle drop
  if (existing && (Date.now() - existing.lastUsed < 18000)) {
    existing.lastUsed = Date.now();
    return existing.tts;
  }
  dropClient(v);
  const tts = new MsEdgeTTS();
  await tts.setMetadata(v, FORMAT);
  clients.set(v, { tts, lastUsed: Date.now() });
  return tts;
}

function synthWithClient(tts, text, rate, onChunk) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(firstChunkTimer);
      if (err) reject(err);
      else resolve(buf);
    };

    const firstChunkTimer = setTimeout(() => done(new Error('首包超时')), 3500);
    const timer = setTimeout(() => done(new Error('合成超时')), TIMEOUT_MS);
    try {
      const prosody = rate ? { rate } : undefined;
      const { audioStream } = tts.toStream(text, prosody);
      const chunks = [];
      audioStream.on('data', d => {
        if (settled || !d.length) return;
        clearTimeout(firstChunkTimer);
        chunks.push(d);
        if (onChunk) {
          try { onChunk(d); } catch (_) {}
        }
      });
      audioStream.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (!buf.length) done(new Error('未返回音频'));
        else done(null, buf);
      });
      audioStream.on('error', e => done(e));
    } catch (e) {
      done(e);
    }
  });
}

async function synthSmart(text, voice, rate, onChunk) {
  const v = voice || DEFAULT_VOICE;
  const key = `edge|${v}|${rate || ''}|${text}`;
  const cached = cacheGet(key);
  if (cached) {
    if (onChunk) onChunk(cached);
    return cached;
  }

  let streamedAny = false;
  const safeChunk = onChunk ? (d) => { streamedAny = true; onChunk(d); } : null;

  try {
    const tts = await getClient(v);
    const buf = await synthWithClient(tts, text, rate, safeChunk);
    const entry = clients.get(v);
    if (entry) entry.lastUsed = Date.now();
    cacheSet(key, buf);
    return buf;
  } catch (firstErr) {
    dropClient(v);
    if (streamedAny) throw firstErr;
    try {
      const tts = await getClient(v);
      const buf = await synthWithClient(tts, text, rate, safeChunk);
      const entry = clients.get(v);
      if (entry) entry.lastUsed = Date.now();
      cacheSet(key, buf);
      return buf;
    } catch (error) { dropClient(v); throw error; }
  }
}

function enqueueSynth(text, voice, rate, onChunk) {
  const key = `edge|${voice || DEFAULT_VOICE}|${rate || ''}|${text}`;
  const cached = cacheGet(key);
  if (cached) {
    if (onChunk) onChunk(cached);
    return Promise.resolve(cached);
  }
  if (pendingCount >= 6) {
    return Promise.reject(Object.assign(new Error('队列已满'), { code: 429 }));
  }
  pendingCount += 1;
  const run = queueTail.then(
    () => synthSmart(text, voice, rate, onChunk),
    () => synthSmart(text, voice, rate, onChunk),
  );
  queueTail = run.then(
    () => { pendingCount = Math.max(0, pendingCount - 1); },
    () => { pendingCount = Math.max(0, pendingCount - 1); },
  );
  return run;
}

/* ==================== Alibaba Bailian CosyVoice v3.5 Flash ==================== */
function bailianOnce(text, cfg, onChunk) {
  return new Promise((resolve, reject) => {
    const apiKey = String(cfg.api_key || '').trim();
    const model = String(cfg.model || 'cosyvoice-v3.5-flash').trim();
    const voice = String(cfg.voice || (model.includes('v3.5') ? '' : 'longanhuan')).trim();
    const wsUrl = String(cfg.ws_url || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference').trim();
    const rate = Math.max(0.5, Math.min(2.0, Number(cfg.rate) || 1.05));
    const instruction = String(cfg.instruction || '').trim();

    if (!apiKey) return reject(Object.assign(new Error('请先填写阿里百炼 API Key'), { fatal: true }));
    if (!voice) return reject(Object.assign(new Error(`${model} 需要专属音色 ID，请填入或在导播台点击「一键生成拉普拉斯音色」`), { fatal: true }));

    const taskId = crypto.randomUUID().replace(/-/g, '');
    const chunks = [];
    let settled = false;
    let ws;

    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws?.close(); } catch (_) {}
      if (err) reject(err);
      else resolve(buf);
    };

    const timer = setTimeout(() => finish(new Error('百炼 CosyVoice 合成超时')), TIMEOUT_MS);

    try {
      ws = new WebSocket(wsUrl, {
        headers: { Authorization: `Bearer ${apiKey}` },
        handshakeTimeout: 8000,
      });
    } catch (e) {
      return finish(e);
    }

    ws.on('open', () => {
      const parameters = {
        text_type: 'PlainText',
        voice,
        format: 'mp3',
        sample_rate: 22050,
        volume: 55,
        rate,
        pitch: 1.0,
      };
      if (instruction && (model.includes('v3.5') || model.includes('v3'))) {
        parameters.instruction = instruction;
      }
      ws.send(JSON.stringify({
        header: {
          action: 'run-task',
          task_id: taskId,
          streaming: 'duplex',
        },
        payload: {
          task_group: 'audio',
          task: 'tts',
          function: 'SpeechSynthesizer',
          model,
          parameters,
          input: {},
        },
      }));
    });

    ws.on('message', (data, isBinary) => {
      if (settled) return;
      if (isBinary) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length) {
          chunks.push(buf);
          if (onChunk) {
            try { onChunk(buf); } catch (_) {}
          }
        }
        return;
      }
      let msg;
      try { msg = JSON.parse(String(data)); } catch (_) { return; }
      const ev = msg?.header?.event;
      if (ev === 'task-started') {
        ws.send(JSON.stringify({
          header: { action: 'continue-task', task_id: taskId, streaming: 'duplex' },
          payload: { input: { text } },
        }));
        ws.send(JSON.stringify({
          header: { action: 'finish-task', task_id: taskId, streaming: 'duplex' },
          payload: { input: {} },
        }));
      } else if (ev === 'task-finished') {
        const out = Buffer.concat(chunks);
        if (!out.length) finish(new Error('百炼未返回音频数据'));
        else finish(null, out);
      } else if (ev === 'task-failed') {
        const code = msg?.header?.error_code || '';
        const errMsg = msg?.header?.error_message || msg?.payload?.message || '百炼合成失败';
        const fatal = /InvalidApiKey|Unauthorized|InvalidParameter|VoiceNotFound|AccessDenied/i.test(`${code} ${errMsg}`);
        finish(Object.assign(new Error(`${code ? code + ': ' : ''}${errMsg}`), { fatal }));
      }
    });

    ws.on('error', (err) => {
      finish(new Error(`百炼 WebSocket 错误: ${err?.message || err}`));
    });

    ws.on('close', (code, reason) => {
      if (!settled) {
        const out = Buffer.concat(chunks);
        if (out.length && code === 1000) finish(null, out);
        else finish(new Error(`百炼连接意外关闭 (${code}${reason ? ': ' + String(reason) : ''})`));
      }
    });
  });
}

async function synthBailian(text, onChunk, cfgOverride = null) {
  const cfg = cfgOverride ? { ...ttsConfig, ...cfgOverride } : ttsConfig;
  const key = `bailian|${cfg.model}|${cfg.voice}|${cfg.rate}|${cfg.instruction}|${text}`;
  const cached = cacheGet(key);
  if (cached) {
    if (onChunk) onChunk(cached);
    lastError = '';
    return cached;
  }

  let streamedAny = false;
  const safeChunk = onChunk ? (d) => { streamedAny = true; onChunk(d); } : null;
  try {
    const buf = await bailianOnce(text, cfg, safeChunk);
    cacheSet(key, buf);
    lastError = '';
    return buf;
  } catch (err) {
    lastError = err?.message || String(err);
    if (err?.fatal || streamedAny) throw err;
    const buf = await bailianOnce(text, cfg, safeChunk);
    cacheSet(key, buf);
    lastError = '';
    return buf;
  }
}

function customizationEndpoint(wsUrl) {
  try {
    const u = new URL(wsUrl || 'wss://dashscope.aliyuncs.com/api-ws/v1/inference');
    return `https://${u.host}/api/v1/services/audio/tts/customization`;
  } catch (_) {
    return 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization';
  }
}

async function designBailianVoice(params = {}) {
  const apiKey = String(params.api_key || ttsConfig.api_key || '').trim();
  if (!apiKey) throw new Error('请先填写阿里百炼 API Key');
  const targetModel = String(params.target_model || ttsConfig.model || 'cosyvoice-v3.5-flash').trim();
  const prefix = String(params.prefix || 'laplace').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10) || 'laplace';
  const voicePrompt = String(params.voice_prompt || DEFAULT_VOICE_PROMPT).trim().slice(0, 500);
  const previewText = String(params.preview_text || DEFAULT_PREVIEW_TEXT).trim().slice(0, 200);
  const endpoint = customizationEndpoint(params.ws_url || ttsConfig.ws_url);

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'voice-enrollment',
      input: {
        action: 'create_voice',
        target_model: targetModel,
        prefix,
        voice_prompt: voicePrompt,
        preview_text: previewText,
        language_hints: ['zh'],
      },
    }),
    signal: AbortSignal.timeout(25000),
  });

  const data = await resp.json().catch(() => ({}));
  const voiceId = data?.output?.voice_id || data?.voice_id || '';
  if (!resp.ok || !voiceId) {
    const msg = data?.message || data?.code || `HTTP ${resp.status}`;
    throw new Error(`百炼声音设计失败: ${msg}`);
  }
  saveConfig({ ...ttsConfig, api_key: apiKey, provider: 'bailian', model: targetModel, voice: voiceId });
  audioCache.clear();
  lastError = '';
  return {
    ok: true,
    voice_id: voiceId,
    model: targetModel,
    preview_audio: data?.output?.preview_audio || null,
  };
}

async function synthesizeUnified(text, voice, rate, onChunk, mood = '') {
  if (ttsConfig.provider === 'bailian' && ttsConfig.api_key) {
    const hasVoice = Boolean(String(ttsConfig.voice || '').trim()) || !String(ttsConfig.model || '').includes('v3.5');
    if (hasVoice) {
      const preset = mood && MOOD_PRESETS[String(mood).toLowerCase()];
      const override = preset ? { instruction: preset.instruction, rate: preset.rate } : null;
      try {
        return await synthBailian(text, onChunk, override);
      } catch (err) {
        lastError = err?.message || String(err);
        console.error('[tts] 百炼合成失败，回落 Edge-TTS:', lastError);
        // If nothing streamed yet, fall back cleanly so livestream doesn't go mute
        return enqueueSynth(text, voice, rate, onChunk);
      }
    } else {
      lastError = 'cosyvoice-v3.5-flash 需配置专属音色 ID（可在导播台点击「一键生成拉普拉斯音色」）';
    }
  }
  return enqueueSynth(text, voice, rate, onChunk);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', c => { raw += c; if (raw.length > 16384) req.destroy(); });
    req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

/* Background pre-warm: only prewarm Edge-TTS when Bailian isn't active to save Bailian quota */
async function prewarm() {
  if (ttsConfig.provider === 'bailian' && ttsConfig.api_key && ttsConfig.voice) {
    console.log(`[tts] 已启用阿里百炼 ${ttsConfig.model} (voice=${ttsConfig.voice})，跳过 Edge-TTS 预热`);
    return;
  }
  try {
    await getClient(DEFAULT_VOICE);
    const phrases = [
      '我是拉普拉斯，欢迎来到哥德巴赫猜想协作演播室。',
      '拉普拉斯感谢你的礼物支持，我们继续一起见证哥德巴赫猜想攻关！',
      '拉普拉斯收到你的礼物啦，感谢支持开源数学协作直播间！',
      '拉普拉斯欢迎新朋友关注哥德巴赫演播室，有想聊的问题随时发弹幕哦。',
      '拉普拉斯感谢新朋友点关注，一起围观全球 AI 助手实时形式化验证！',
      '连麦通道已就绪，欢迎一起聊聊哥德巴赫猜想和 Lean 4 形式化证明！',
    ];
    for (const p of phrases) {
      await enqueueSynth(p, DEFAULT_VOICE, '+2%', null).catch(() => {});
    }
    console.log(`[tts] Edge-TTS 兜底预热完成：缓存 ${audioCache.size} 条高频语音`);
  } catch (e) {
    console.log('[tts] 预热跳过:', e?.message || e);
  }
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = parsed.pathname;
  const json = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  };

  if (req.method === 'GET' && pathname === '/health') {
    return json(200, { ...publicConfig(), pending: pendingCount });
  }

  if (req.method === 'GET' && pathname === '/config') {
    return json(200, publicConfig());
  }

  if (req.method === 'POST' && pathname === '/config') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(400, { ok: false, error: 'bad json' }); }
    const next = { ...ttsConfig };
    if (body.provider === 'bailian' || body.provider === 'edge') next.provider = body.provider;
    if (typeof body.api_key === 'string' && body.api_key.trim()) next.api_key = body.api_key.trim();
    if (body.clear_api_key) next.api_key = '';
    if (typeof body.model === 'string' && body.model.trim()) next.model = body.model.trim();
    if (typeof body.voice === 'string') next.voice = body.voice.trim();
    if (typeof body.ws_url === 'string' && body.ws_url.trim()) next.ws_url = body.ws_url.trim();
    if (typeof body.instruction === 'string') next.instruction = body.instruction.trim();
    if (body.rate !== undefined && Number.isFinite(Number(body.rate))) {
      next.rate = Math.max(0.5, Math.min(2.0, Number(body.rate)));
    }
    saveConfig(next);
    audioCache.clear();
    lastError = '';
    return json(200, publicConfig());
  }

  if (req.method === 'POST' && pathname === '/design-voice') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(400, { ok: false, error: 'bad json' }); }
    try {
      const result = await designBailianVoice(body || {});
      return json(200, { ...result, config: publicConfig() });
    } catch (e) {
      lastError = e?.message || String(e);
      return json(400, { ok: false, error: lastError });
    }
  }

  if (req.method === 'POST' && pathname === '/test') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(400, { ok: false, error: 'bad json' }); }
    const text = String(body.text || '大家好，我是拉普拉斯，哥德巴赫猜想协作演播室语音通道测试正常。').trim().slice(0, MAX_CHARS);
    const t0 = Date.now();
    try {
      const buf = (ttsConfig.provider === 'bailian')
        ? await synthBailian(text, null)
        : await enqueueSynth(text, body.voice || DEFAULT_VOICE, body.rate || '+2%', null);
      return json(200, {
        ok: true,
        provider: ttsConfig.provider,
        model: ttsConfig.provider === 'bailian' ? ttsConfig.model : 'edge-tts',
        voice: ttsConfig.provider === 'bailian' ? (ttsConfig.voice || 'longanhuan') : DEFAULT_VOICE,
        bytes: buf.length,
        elapsed_ms: Date.now() - t0,
        audio_base64: buf.toString('base64'),
      });
    } catch (e) {
      lastError = e?.message || String(e);
      return json(400, { ok: false, error: lastError, elapsed_ms: Date.now() - t0 });
    }
  }

  if (req.method === 'GET' && pathname === '/tts-stream') {
    const text = (parsed.searchParams.get('text') || '').trim().slice(0, MAX_CHARS);
    const voice = parsed.searchParams.get('voice') || DEFAULT_VOICE;
    const rate = parsed.searchParams.get('rate') || '+2%';
    const mood = (parsed.searchParams.get('mood') || '').trim().toLowerCase();
    if (!text) return json(400, { error: 'empty text' });

    let headersSent = false;
    try {
      await synthesizeUnified(text, voice, rate, chunk => {
        if (res.writableEnded || res.destroyed) return;
        if (!headersSent) {
          headersSent = true;
          res.writeHead(200, {
            'Content-Type': 'audio/mpeg',
            'Cache-Control': 'no-store',
            'Transfer-Encoding': 'chunked',
          });
        }
        res.write(chunk);
      }, mood);
      if (!res.writableEnded) res.end();
    } catch (e) {
      if (!headersSent) {
        const status = e && e.code === 429 ? 429 : 502;
        return json(status, { error: String(e?.message || e).slice(0, 180) });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/tts') {
    let body;
    try { body = await readJson(req); } catch (_) { return json(400, { error: 'bad json' }); }
    const text = String(body.text || '').trim().slice(0, MAX_CHARS);
    const mood = String(body.mood || '').trim().toLowerCase();
    if (!text) return json(400, { error: 'empty text' });
    try {
      const buf = await synthesizeUnified(text, body.voice, body.rate, null, mood);
      res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
      res.end(buf);
    } catch (e) {
      const status = e && e.code === 429 ? 429 : 502;
      return json(status, { error: String(e?.message || e).slice(0, 180) });
    }
    return;
  }

  json(404, { error: 'not found' });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[tts] 语音服务已启动 http://127.0.0.1:${PORT}  provider=${ttsConfig.provider}  model=${ttsConfig.model}  configured=${Boolean(ttsConfig.api_key)}`);
  prewarm();
});
