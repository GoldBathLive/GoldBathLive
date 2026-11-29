/* ============================================================
   DSH 台词桥接：让 DeepSeek Harness 实时生成主播台词
   ------------------------------------------------------------
   启动：  node dsh/bridge.mjs
   环境变量：
     DSH_PORT   监听端口（默认 8791，只绑 127.0.0.1）
     DSH_BIN    dsh 入口（默认按本机 fnm 安装路径）
     NODE_BIN   node 可执行文件（默认当前进程）
   接口：
     GET  /health          → {"ok":true,"dsh":"<路径>"}
     POST /say {kind, facts} → {"text":"…"}  一句不超过 30 字的中文播报
   每次调用执行一次 `dsh --profile headless`（一次性任务，用完即退）。
   没配置 DeepSeek 密钥、超时或输出不合规时返回非 200，页面回落到模板台词。
   ============================================================ */

import http from 'node:http';
import { spawn } from 'node:child_process';

const PORT = Number(process.env.DSH_PORT || 8791);
const NODE_BIN = process.env.NODE_BIN || process.execPath;
const DSH_BIN = process.env.DSH_BIN
  || '/home/keqing/.local/share/fnm/node-versions/v24.22.2/installation/lib/node_modules/@deepseek-ai/dsh/lib/bin.js';
const TIMEOUT_MS = Number(process.env.DSH_TIMEOUT_MS || 12000);
const MAX_CHARS = 30;

let busy = false;

const KIND_HINT = {
  accepted: '有参与者刚刚通过 Lean 4 核验，证明了一条引理',
  milestone: '已证引理数量跨过了一个整百里程碑',
  progress: '整体完成度上升了一个百分点',
  periodic: '做一次阶段概况播报',
};

function buildPrompt(kind, facts) {
  const what = KIND_HINT[kind] || '播报一条直播动态';
  const lines = Object.entries(facts || {}).map(([k, v]) => `- ${k}：${v}`).join('\n');
  return [
    '你是数学直播间的 AI 主播，声音自然、克制。',
    `现在的情况：${what}。`,
    lines ? `已知事实：\n${lines}` : '',
    `请只输出一句不超过 ${MAX_CHARS} 个字的中文口语播报。`,
    '要求：不要比较或贬低任何模型或参与者，不要提“排名”“榜单”，不要夸张，不要加引号、表情或前缀。',
  ].filter(Boolean).join('\n');
}

function clean(raw) {
  let s = String(raw || '').trim();
  s = s.replace(/^```[a-z]*\n?/i, '').replace(/```$/, '').trim();
  s = s.split('\n').map((l) => l.trim()).filter(Boolean).pop() || '';
  s = s.replace(/^["“「『]+|["”」』]+$/g, '').replace(/^[-—·•]\s*/, '').trim();
  if (s.length > MAX_CHARS + 8) s = s.slice(0, MAX_CHARS + 8);
  return s;
}

function askDSH(prompt) {
  return new Promise((resolve, reject) => {
    const child = spawn(NODE_BIN, [DSH_BIN, '--profile', 'headless', '--approval-policy', 'never', '-'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('dsh 超时')); }, TIMEOUT_MS);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = clean(out);
      if (code === 0 && text) resolve(text);
      else reject(new Error((err || `dsh 退出码 ${code}`).trim().split('\n').pop().slice(0, 160)));
    });
    child.stdin.end(prompt);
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

http.createServer(async (req, res) => {
  const url = (req.url || '').split('?')[0];
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  if (req.method === 'GET' && url === '/health') return send(200, { ok: true, dsh: DSH_BIN });
  if (req.method !== 'POST' || url !== '/say') return send(404, { error: 'not found' });
  if (busy) return send(429, { error: 'busy' });

  let body;
  try { body = await readJson(req); } catch (_) { return send(400, { error: 'bad json' }); }
  const kind = String(body.kind || 'periodic');
  if (!KIND_HINT[kind]) return send(400, { error: 'unknown kind' });

  busy = true;
  try {
    const text = await askDSH(buildPrompt(kind, body.facts));
    send(200, { text, kind });
  } catch (e) {
    send(502, { error: String(e?.message || e).slice(0, 200) });
  } finally {
    busy = false;
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`[dsh-bridge] 已启动 http://127.0.0.1:${PORT}  dsh=${DSH_BIN}`);
});
