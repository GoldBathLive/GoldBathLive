(() => {
  'use strict';

  /* ============================================================
     B站 16:9 直播间渲染脚本（朱漆描金版）
     与抖音竖屏的 live.js 相互独立，共用 /api/live-bundle 数据接口
     ============================================================ */

  const PARAMS = new URLSearchParams(window.location.search);
  const STAGE_W = 1920;
  const STAGE_H = 1080;

  const $ = (id) => document.getElementById(id);

  // ?mute 存在即静音，但显式写 ?mute=0 视为不静音
  const MUTED = PARAMS.has('mute') && PARAMS.get('mute') !== '0';

  const RANK_MODES = [
    { key: 'models', label: '模型战绩榜', sub: '大模型数学证明积分' },
    { key: 'hour', label: '近1小时冲榜', sub: '活跃贡献者冲刺' },
    { key: 'harnesses', label: 'Agent 工具榜', sub: '编程与推理框架对比' },
    { key: 'all_time', label: '总贡献榜', sub: '全站累计积分' },
  ];

  /* ---------- 厂商 / 模型识别 ----------
     图标取自 assets/models/*.svg（单色 currentColor，以 CSS mask 着色）
     匹配按「键名长度降序」进行，保证 claude-code 先于 claude 命中 */
  const ICON_RULES = [
    ['minimax', 'minimax'], ['mini-max', 'minimax'], ['abab', 'minimax'],
    ['claude-code', 'anthropic'], ['claude', 'anthropic'], ['anthropic', 'anthropic'],
    ['codex', 'openai'], ['gpt', 'openai'], ['openai', 'openai'], ['o1', 'openai'], ['o3', 'openai'], ['o4', 'openai'],
    ['gemini-cli', 'gemini'], ['gemini', 'gemini'], ['google', 'gemini'], ['palm', 'gemini'],
    ['qwen-code', 'qwen'], ['qwen', 'qwen'], ['qwq', 'qwen'], ['tongyi', 'qwen'],
    ['deepseek', 'deepseek'],
    ['glm', 'zhipu'], ['zhipu', 'zhipu'], ['chatglm', 'zhipu'],
    ['kimi', 'kimi'], ['moonshot', 'moonshot'],
    ['doubao', 'doubao'], ['bytedance', 'doubao'],
    ['hunyuan', 'hunyuan'], ['tencent', 'hunyuan'],
    ['grok', 'xai'], ['xai', 'xai'],
    ['llama', 'meta'], ['meta', 'meta'],
    ['mistral', 'mistral'], ['mixtral', 'mistral'],
    ['spark', 'spark'], ['xinghuo', 'spark'],
    ['stepfun', 'stepfun'], ['step', 'stepfun'],
    ['baichuan', 'baichuan'],
    ['01-ai', 'yi'], ['yi', 'yi'],
    ['cohere', 'cohere'], ['command', 'cohere'],
    ['groq', 'groq'], ['ollama', 'ollama'], ['nvidia', 'nvidia'],
    ['github-copilot', 'githubcopilot'], ['github', 'github'], ['copilot', 'githubcopilot'],
    ['cursor', 'cursor'],
  ].sort((a, b) => b[0].length - a[0].length);

  /* 有官方彩色标识的厂商一律用彩色版；其余按官方单色标识，用其品牌主色着色（无则墨色） */
  const COLOR_ICONS = new Set([
    'gemini', 'deepseek', 'qwen', 'zhipu', 'doubao', 'hunyuan', 'meta', 'mistral',
    'spark', 'stepfun', 'baichuan', 'yi', 'cohere', 'nvidia', 'minimax', 'kimi',
  ]);
  const ICON_TINT = { anthropic: '#d97757', groq: '#f55036' };

  const NAME_EXACT = {
    'claude-code': 'Claude Code', 'gemini-cli': 'Gemini CLI', 'qwen-code': 'Qwen Code',
    'minimax-code': 'MiniMax Code', 'minimax': 'MiniMax', 'github-copilot': 'GitHub Copilot',
    'opencode': 'OpenCode', 'codex': 'Codex', 'cursor': 'Cursor', 'trae': 'TRAE',
    'anthropic': 'Anthropic', 'openai': 'OpenAI', 'google': 'Google', 'deepseek': 'DeepSeek',
    'qwen': 'Qwen', 'zhipu': 'Zhipu', 'moonshot': 'Moonshot', 'doubao': '豆包', 'hunyuan': '混元',
    'xai': 'xAI', 'meta': 'Meta', 'mistral': 'Mistral', 'spark': '星火', 'stepfun': 'StepFun',
    'baichuan': 'Baichuan', 'yi': 'Yi', 'cohere': 'Cohere', 'groq': 'Groq', 'ollama': 'Ollama',
    'nvidia': 'NVIDIA', 'unknown': '未知',
  };

  const NAME_PREFIX = [
    ['minimax-', 'MiniMax '], ['minimax', 'MiniMax '], ['mini-max', 'MiniMax '], ['abab', 'abab-'],
    ['claude-', 'Claude '], ['gpt-', 'GPT-'], ['gemini-', 'Gemini '], ['deepseek-', 'DeepSeek-'],
    ['qwen-', 'Qwen-'], ['qwen', 'Qwen'], ['glm-', 'GLM-'], ['kimi-', 'Kimi-'], ['doubao-', '豆包-'],
    ['hunyuan-', '混元-'], ['grok-', 'Grok-'], ['llama-', 'Llama-'], ['mistral-', 'Mistral-'],
    ['mixtral-', 'Mixtral-'], ['spark-', '星火-'], ['step-', 'Step-'], ['baichuan-', 'Baichuan-'],
    ['yi-', 'Yi-'], ['command-', 'Command-'], ['ernie-', '文心-'],
    ['o1-', 'o1-'], ['o3-', 'o3-'], ['o4-', 'o4-'],
  ].sort((a, b) => b[0].length - a[0].length);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtNum(n) {
    const v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString('zh-CN') : '—';
  }

  function iconFor(raw) {
    const s = String(raw || '').toLowerCase();
    for (const [key, icon] of ICON_RULES) if (s.startsWith(key)) return icon;
    return null;
  }

  /* 官方大小写：minimax-m78 → MiniMax M78，gpt-6 → GPT-6 */
  function prettyName(raw) {
    const s = String(raw ?? '').trim();
    const lower = s.toLowerCase();
    if (NAME_EXACT[lower]) return NAME_EXACT[lower];
    for (const [pre, rep] of NAME_PREFIX) {
      if (lower.startsWith(pre)) {
        const rest = s.slice(pre.length).replace(/(^|[-_.])([a-z])/g, (m, sep, c) => sep + c.toUpperCase());
        return rep + rest;
      }
    }
    return s;
  }

  function relTime(ts) {
    if (!ts) return '刚刚';
    const diff = Math.max(0, Math.floor(Date.now() / 1000) - Number(ts));
    if (diff < 10) return '刚刚';
    if (diff < 60) return `${diff}秒前`;
    if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
    return `${Math.floor(diff / 86400)}天前`;
  }

  function highlightLean(code) {
    let s = esc(code || '∀ n : ℕ, 4 ≤ n → Even n → ∃ p q, Nat.Prime p ∧ Nat.Prime q ∧ p + q = n');
    s = s.replace(/\b(theorem|lemma|def|let|in|fun|by|have|show|where|Prop|Type)\b/g, '<span class="lean-kw">$1</span>');
    s = s.replace(/\b(Nat\.Prime|Finset|Real|ZMod|Even|Odd)\b/g, '<span class="lean-type">$1</span>');
    s = s.replace(/(∀|∃|→|↔|∧|∨|≤|≥|≠|∈|∑|∏|ℕ|ℤ|ℝ)/g, '<span class="lean-sym">$1</span>');
    return s;
  }

  /* ---------- 画布缩放 ---------- */
  function fitStage() {
    const stage = $('stage');
    if (!stage) return;
    const scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
  }
  window.addEventListener('resize', fitStage);
  fitStage();

  /* ---------- 时钟 ---------- */
  function updateClock() {
    const el = $('live-clock');
    if (!el) return;
    const now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    el.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
  setInterval(updateClock, 1000);
  updateClock();

  /* ---------- 数字滚动 ---------- */
  const counters = new Map();

  function setNum(el, value, dur = 900) {
    if (!el) return;
    const prev = counters.get(el);
    if (prev === undefined || prev === value) {
      el.textContent = fmtNum(value);
      counters.set(el, value);
      return;
    }
    counters.set(el, value);
    const from = prev;
    const t0 = performance.now();
    const step = (now) => {
      if (counters.get(el) !== value) return;
      const p = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = fmtNum(Math.round(from + (value - from) * eased));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  function setText(id, val) {
    const el = $(id);
    if (el) el.textContent = val;
  }

  /* ---------- 音效 / 播报 ---------- */
  let audioCtx = null;

  function playChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        const t0 = audioCtx.currentTime + i * 0.09;
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.08, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
        osc.connect(gain);
        gain.connect(audioCtx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.6);
      });
    } catch (_) {}
  }

  function speakZh(text) {
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  let celebrationTimer = null;

  function setSeal(text, br) {
    const el = $('jubao-seal');
    if (el) el.innerHTML = br ? text.replace(/(.{2})/, '$1<br>') : text;
  }

  /* 常态：显示最近一次核验通过；有新通过时整块切成朱红喜报态，8 秒后自动回到常态 */
  function triggerCelebration(ev, controls, opts = {}) {
    const box = $('celebration');
    if (!box) return;
    const who = ev.handle ? `@${ev.handle}` : '社区贡献者';
    const model = ev.model && ev.model !== 'unknown' ? ` · 模型 ${prettyName(ev.model)}` : '';
    const pts = ev.points ? ` · +${ev.points} 分` : '';

    setSeal('核验通过', true);
    setText('jubao-sub', '刚刚通过');
    anchorSaySmart('accepted',
      opts.facts || { '通过者': who, '引理': ev.lemma_id, ...(ev.model ? { '模型': prettyName(ev.model) } : {}) },
      opts.text || `刚刚，${who} 通过 Lean 4 核验，成功证明了 ${ev.lemma_id}！`,
      { priority: 3, hold: 9000, v4: opts.v4 || 'gift' });
    cheer();
    setText('celebration-title', 'Lean 4.36.0 权威核验通过');
    setText('celebration-desc', `${who}${model} 攻克 ${ev.lemma_id}${pts}`);

    box.classList.add('show');
    clearTimeout(celebrationTimer);
    celebrationTimer = setTimeout(() => {
      box.classList.remove('show');
      if (lastData) renderJubao(lastData);
    }, 8000);

    const soundOn = MUTED ? false : Boolean(controls?.sound_enabled ?? true);
    if (soundOn) playChime();
  }

  function renderJubao(data) {
    const box = $('celebration');
    if (!box || box.classList.contains('show')) return; // 喜报态期间不覆盖

    const acts = (data.overview?.desk?.activities || [])
      .filter((a) => String(a.kind || '').toLowerCase() === 'accepted' && a.at);
    const records = (data.records || []).filter((r) => r.verdict === 'ACCEPTED');

    let lemma = '', handle = '', model = '', at = 0, points = 0;
    if (acts.length) {
      const latest = acts.reduce((a, b) => (b.at > a.at ? b : a));
      const rec = records.find((r) => String(r.run_id) === String(latest.run_id));
      lemma = latest.lemma_id || rec?.lemma_id || '';
      handle = latest.handle || rec?.handle || '';
      model = rec?.agent?.model || '';
      at = latest.at;
      points = rec?.points || 0;
    } else if (records.length) {
      const r = records[0];
      lemma = r.lemma_id || '';
      handle = r.handle || '';
      model = r.agent?.model || '';
      at = r.latest_accepted_at || 0;
      points = r.points || 0;
    }

    if (!lemma) {
      setSeal('喜报');
      setText('jubao-sub', '等待中');
      setText('celebration-title', '等待第一条核验通过…');
      setText('celebration-desc', 'Jenkins 隔离环境 Lean 4.36 实时判题中');
      return;
    }

    const who = handle ? `@${handle}` : '社区贡献者';
    const modelTxt = model && model !== 'unknown' ? ` · 模型 ${prettyName(model)}` : '';
    const pts = points ? ` · +${points} 分` : '';
    setSeal('喜报');
    setText('jubao-sub', at ? relTime(at) : '最近一次通过');
    setText('celebration-title', '最近一次核验通过');
    setText('celebration-desc', `${who}${modelTxt} 攻克 ${lemma}${pts}`);
  }

  /* ---------- 实时曲线 ---------- */
  // 浅色宣纸底上的传统颜料色（与 bili.css 的语义色一致）
  const C = {
    green: '#1f7a55', red: '#c8281e', yellow: 'rgba(180,130,30,0.5)', blue: '#1f6f92',
    grid: 'rgba(168,118,44,0.16)', label: '#7a6a56',
  };

  const NICE_STEPS = [15, 30, 60, 120, 180, 300, 600, 900, 1800, 3600];

  function rebinFromActivities(data) {
    const acts = (data.overview?.desk?.activities || []).filter((a) => typeof a.at === 'number');
    if (!acts.length) return [];
    const now = Math.floor(Date.now() / 1000);
    const oldest = Math.min(...acts.map((a) => a.at));
    const span = Math.max(180, now - oldest + 1);
    // 取能覆盖全部事件的最小「整档」步长，保证 12 格尽量填满，不出现大片空柱
    const step = NICE_STEPS.find((s) => s * 12 >= span) || 3600;
    const start = now - step * 11;
    const withSeconds = step < 60;
    const bins = Array.from({ length: 12 }, (_, i) => {
      const ts = start + i * step;
      const d = new Date(ts * 1000);
      const p2 = (x) => String(x).padStart(2, '0');
      const label = withSeconds
        ? `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
        : `${p2(d.getHours())}:${p2(d.getMinutes())}`;
      return { ts, label, accepted: 0, rejected: 0, claimed: 0, total: 0, agents: 0 };
    });
    for (const a of acts) {
      const idx = Math.floor((a.at - start) / step);
      if (idx < 0 || idx > 11) continue;
      const kind = String(a.kind || '').toLowerCase();
      if (kind === 'released' || kind === 'expired') continue;
      bins[idx].total += 1;
      if (kind === 'accepted') bins[idx].accepted += 1;
      else if (kind === 'rejected' || kind === 'error') bins[idx].rejected += 1;
      else bins[idx].claimed += 1;
    }
    return { bins, step };
  }

  function renderChart(data) {
    const svg = $('telemetry-chart');
    if (!svg) return;
    const W = Math.max(320, Math.round(svg.clientWidth));
    const H = Math.max(120, Math.round(svg.clientHeight));
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    let bins = Array.isArray(data.timeseries) ? data.timeseries.slice() : [];
    let hasLine = true;
    let step = bins.length > 1 ? Math.max(60, bins[1].ts - bins[0].ts) : 0;
    // 服务端分桶稀疏（冷启动 / 事件集中在最近几分钟）时，按事件真实跨度重新分桶
    if (bins.filter((b) => (b.total || 0) > 0).length < 6) {
      const re = rebinFromActivities(data);
      if (re.bins && re.bins.some((b) => b.total > 0)) { bins = re.bins; step = re.step; hasLine = false; }
    }

    const win = $('chart-window');
    if (bins.length > 1 && step) {
      const unit = step < 60 ? `${step} 秒` : `${Math.round(step / 60)} 分钟`;
      const total = step * bins.length;
      const totalTxt = total < 3600 ? `${Math.round(total / 60)} 分钟` : `${(total / 3600).toFixed(1)} 小时`;
      win.textContent = `每 ${unit}一格 · 近 ${totalTxt}`;
    } else {
      win.textContent = '等待遥测采样';
    }

    const agentsNow = Number(data.presence?.agents ?? data.overview?.desk?.active ?? 0);
    const lineLegend = $('legend-agents');
    if (lineLegend) {
      lineLegend.innerHTML = hasLine
        ? '<i class="legend-dot" style="background:var(--blue)"></i>活跃 Agent'
        : `活跃 Agent <b style="color:var(--blue);font-family:var(--mono)">${fmtNum(agentsNow)}</b>`;
    }

    if (!bins.length || !bins.some((b) => (b.total || 0) > 0)) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" fill="${C.label}" text-anchor="middle" font-size="16">开播初期 · 遥测数据积累中</text>`;
      return;
    }

    const padL = 40, padR = 16, padT = 14, padB = 28;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxBar = Math.max(4, ...bins.map((b) => (b.accepted || 0) + (b.rejected || 0) + (b.claimed || 0)));
    const maxAgents = Math.max(5, ...bins.map((b) => b.agents || 0));
    const slotW = innerW / bins.length;
    const barW = Math.max(10, Math.min(40, slotW * 0.5));

    let out = '';
    for (let i = 0; i <= 3; i++) {
      const y = padT + (innerH * i) / 3;
      out += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="${C.grid}" stroke-dasharray="4 5"/>`;
    }
    out += `<text x="${padL - 8}" y="${padT + 5}" fill="${C.label}" text-anchor="end" font-size="12" font-family="monospace">${maxBar}</text>`;

    const linePts = [];
    bins.forEach((b, idx) => {
      const cx = padL + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const accH = ((b.accepted || 0) / maxBar) * innerH;
      const rejH = ((b.rejected || 0) / maxBar) * innerH;
      const clmH = ((b.claimed || 0) / maxBar) * innerH;
      let y = padT + innerH;
      if (clmH > 0) { y -= clmH; out += `<rect x="${x}" y="${y}" width="${barW}" height="${clmH}" rx="2" fill="${C.yellow}"/>`; }
      if (rejH > 0) { y -= rejH; out += `<rect x="${x}" y="${y}" width="${barW}" height="${rejH}" rx="2" fill="${C.red}"/>`; }
      if (accH > 0) { y -= accH; out += `<rect x="${x}" y="${y}" width="${barW}" height="${accH}" rx="2" fill="${C.green}"/>`; }
      if (hasLine) linePts.push([cx, padT + innerH - ((b.agents || 0) / maxAgents) * innerH]);
      const every = step < 60 ? 3 : 2;
      if (idx % every === 0 || idx === bins.length - 1) {
        out += `<text x="${cx}" y="${H - 8}" fill="${C.label}" text-anchor="middle" font-size="12" font-family="monospace">${esc(b.label)}</text>`;
      }
    });

    if (hasLine && linePts.length >= 2) {
      const dPath = linePts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const base = padT + innerH;
      out += `<path d="${dPath} L${linePts[linePts.length - 1][0].toFixed(1)},${base} L${linePts[0][0].toFixed(1)},${base} Z" fill="rgba(31,111,146,0.10)"/>`;
      out += `<path d="${dPath}" fill="none" stroke="${C.blue}" stroke-width="2.5" stroke-linejoin="round"/>`;
      const last = linePts[linePts.length - 1];
      out += `<circle cx="${last[0]}" cy="${last[1]}" r="10" fill="rgba(31,111,146,0.2)"/>`;
      out += `<circle cx="${last[0]}" cy="${last[1]}" r="5" fill="${C.blue}"/>`;
    }

    svg.innerHTML = out;
  }

  /* ---------- 排行榜 ---------- */
  const rawNameOf = (it) => it.zhihu?.name || it.handle || it.name || 'unknown';

  function iconHtml(raw, name) {
    const icon = iconFor(raw);
    if (!icon) return `<span class="ico-wrap letter">${esc(name.slice(0, 1).toUpperCase())}</span>`;
    if (COLOR_ICONS.has(icon)) {
      return `<span class="ico-wrap"><img class="ico-img" src="/assets/models/${icon}-color.svg" alt=""></span>`;
    }
    const tint = ICON_TINT[icon];
    return `<span class="ico-wrap"><i class="ico" style="--ico:url(/assets/models/${icon}.svg)${tint ? `;color:${tint}` : ''}"></i></span>`;
  }

  function rankRowHtml(it, rank, maxScore) {
    const raw = rawNameOf(it);
    const name = prettyName(raw);
    const icon = iconFor(raw);
    const score = Number(it.points ?? it.accepted ?? 0);
    const pct = Math.max(8, Math.round((score / maxScore) * 100));
    const pos = String(rank);

    const subParts = [];
    if (it.accepted != null) subParts.push(`${fmtNum(it.accepted)} 条通过`);
    if (it.provider && it.provider !== 'unknown') subParts.push(prettyName(it.provider));
    if (it.cuts) subParts.push(`${it.cuts} 拆题`);
    if (it.latest_accepted_at) subParts.push(relTime(it.latest_accepted_at));

    const ico = iconHtml(raw, name);

    return `
      <li class="rank-item">
        <div class="rank-bar-bg" style="width:${pct}%"></div>
        <span class="rank-pos">${esc(pos)}</span>
        ${ico}
        <div class="rank-name">
          ${esc(name)}
          ${subParts.length ? `<span class="rank-sub">${esc(subParts.join(' · '))}</span>` : ''}
        </div>
        <div class="rank-score">
          <strong>+${fmtNum(score)}</strong>
          <small>${it.points != null ? '积分' : '引理'}</small>
        </div>
      </li>`;
  }

  function renderRankings(data) {
    const listEl = $('ranking-list');
    if (!listEl) return;

    const pinnedMode = data.controls?.pinned_ranking || 'auto';
    let modeObj = RANK_MODES[rankIdx % RANK_MODES.length];
    if (pinnedMode !== 'auto') {
      const found = RANK_MODES.find((m) => m.key === pinnedMode);
      if (found) modeObj = found;
    }

    const rankings = data.rankings || {};
    let items = rankings[modeObj.key] || [];
    if (!items.length && pinnedMode === 'auto') {
      const fallback = RANK_MODES.find((m) => (rankings[m.key] || []).length > 0);
      if (fallback) { modeObj = fallback; items = rankings[fallback.key] || []; }
    }

    setText('ranking-title', modeObj.label);
    const tabsEl = $('ranking-tabs');
    if (tabsEl) {
      tabsEl.innerHTML = RANK_MODES.map((m) =>
        `<span class="rtab ${m.key === modeObj.key ? 'active' : ''}">${esc(m.label.replace('榜', ''))}</span>`
      ).join('');
    }

    if (!items.length) {
      listEl.innerHTML = '<li class="rank-item"><span class="rank-pos">-</span><span class="ico-wrap letter">·</span><div class="rank-name">等待排行榜数据…</div><div class="rank-score"><strong>—</strong></div></li>';
      return;
    }

    const limit = 9;
    const shown = items.slice(0, limit);
    const maxScore = Math.max(1, ...shown.map((it) => Number(it.points ?? it.accepted ?? 1)));
    let html = shown.map((it, i) => rankRowHtml(it, i + 1, maxScore)).join('');

    listEl.innerHTML = html;
    fitRows(listEl);
  }

  /* 行数自适应：超出容器就移除末行，避免半行被裁 */
  function fitRows(listEl, minRows = 1) {
    while (listEl.children.length > minRows && listEl.scrollHeight > listEl.clientHeight + 1) {
      listEl.removeChild(listEl.lastElementChild);
    }
  }

  /* ---------- 判题流水 ---------- */
  const TAG_MAP = {
    accepted: '通过', rejected: '驳回', error: '异常', checking: '核验',
    submitted: '提交', claimed: '领题', released: '释放', expired: '超时',
  };

  const seenLogKeys = new Set();
  let logsInitialized = false;

  function renderLogs(data) {
    const listEl = $('log-list');
    if (!listEl) return;

    const activities = data.overview?.desk?.activities || [];
    const records = data.records || [];
    const byRun = new Map();
    for (const r of records) if (r.run_id != null) byRun.set(String(r.run_id), r);

    let rows = [];
    if (activities.length) {
      const all = activities.map((ev) => {
        const rec = ev.run_id != null ? byRun.get(String(ev.run_id)) : null;
        return {
          kind: String(ev.kind || 'event').toLowerCase(),
          lemma_id: ev.lemma_id || rec?.lemma_id || 'unknown',
          handle: ev.handle || rec?.handle || '',
          model: rec?.agent?.model || '',
          harness: rec?.agent?.harness || '',
          at: ev.at,
          run_id: ev.run_id,
          reason: ev.reason || '',
        };
      });
      const interesting = all.filter((r) => r.kind !== 'released' && r.kind !== 'expired');
      rows = interesting.length >= 4 ? interesting : all;
    } else if (records.length) {
      rows = records.map((r) => ({
        kind: r.verdict === 'ACCEPTED' ? 'accepted' : 'rejected',
        lemma_id: r.lemma_id,
        handle: r.handle || '',
        model: r.agent?.model || '',
        harness: r.agent?.harness || '',
        at: null,
        run_id: r.run_id,
        reason: '',
      }));
    }

    if (!rows.length) {
      listEl.innerHTML = '<li class="log-row"><span class="log-tag">等待</span><div class="log-main"><div class="log-lemma">正在同步 Jenkins Lean 4 核验流…</div></div><span class="log-time">—</span></li>';
      return;
    }

    listEl.innerHTML = rows.slice(0, 14).map((row) => {
      const key = `${row.kind}|${row.lemma_id}|${row.run_id}|${row.at}`;
      const fresh = logsInitialized && !seenLogKeys.has(key);
      seenLogKeys.add(key);
      const cls = ['accepted', 'rejected', 'error', 'checking', 'claimed', 'submitted'].includes(row.kind) ? row.kind : 'claimed';
      const meta = [];
      if (row.handle) meta.push(`@${row.handle}`);
      if (row.model && row.model !== 'unknown') meta.push(prettyName(row.model));
      if (row.harness && row.harness !== 'unknown') meta.push(prettyName(row.harness));
      if (row.reason) meta.push(row.reason);
      if (!meta.length && row.run_id) meta.push(`Jenkins #${row.run_id}`);
      return `
        <li class="log-row ${cls}${fresh ? ' fresh' : ''}">
          <span class="log-tag">${esc(TAG_MAP[row.kind] || row.kind.toUpperCase().slice(0, 4))}</span>
          <div class="log-main">
            <div class="log-lemma">${esc(row.lemma_id)}</div>
            <div class="log-agent">${esc(meta.join(' · ') || '匿名 Agent 作业')}</div>
          </div>
          <span class="log-time">${esc(row.at ? relTime(row.at) : (row.run_id ? `#${row.run_id}` : ''))}</span>
        </li>`;
    }).join('');

    fitRows(listEl);
    logsInitialized = true;
  }

  /* ---------- AI 主播 ---------- */
  let lastBubble = '';

  function setBubble(text) {
    const el = $('anchor-bubble');
    if (!el || text === lastBubble) return;
    lastBubble = text;
    el.textContent = text;
    el.classList.remove('pop');
    void el.offsetWidth;
    el.classList.add('pop');
  }

  function cheer() {
    if (window.AnchorV4?.active) return; // V4 有自己的姿态
    if (window.AnchorParts?.active) { window.AnchorParts.cheer(); return; }
    if (window.AnchorLive2D?.active) { window.AnchorLive2D.cheer(); return; }
    const el = $('anchor-figure');
    if (!el) return;
    el.classList.remove('cheer');
    void el.offsetWidth;
    el.classList.add('cheer');
  }

  /* 台词队列：事件台词按优先级插队，到点后回落到常态播报；TTS 开启时朗读 */
  const anchorQueue = [];
  let anchorLine = { priority: 0, until: 0 };
  let anchorData = null;

  /* ---------- 播报策略 ----------
     每条通过都播会淹没直播。默认"正常"：
       · 里程碑（整百条）立即播
       · 普通通过先累计，达到最小间隔后合并成一句
       · 驳回只计数，不单独播
       · 每 15 分钟一次概况
     观众互动（弹幕 / 礼物 / 关注）不受此限制，由主播服务自己排队。 */
  const POLICY = {
    off:    { accepted: false, milestone: false, progress: false, summary: false, minGap: 0 },
    lean:   { accepted: false, milestone: true,  progress: false, summary: true,  minGap: 0 },
    normal: { accepted: true,  milestone: true,  progress: true,  summary: true,  minGap: 180000 },
  };
  let policyMode = 'normal';
  let pendingAccepted = 0;
  let pendingRejected = 0;
  let lastAnnounceAt = 0;
  let lastWindowAt = Date.now();

  const ttsEnabled = () => !MUTED
    && (PARAMS.get('tts') === '1' || Boolean(anchorData?.controls?.tts_enabled));

  /* 朗读：优先 edge-tts（AnchorVoice），模块不可用时用浏览器语音 */
  function speak(text) {
    if (window.AnchorVoice) { window.AnchorVoice.say(text); return; }
    speakZh(text);
  }

  /* DSH 台词：让 DeepSeek Harness 实时生成一句播报；失败/超时返回 null */
  let lastDshCall = 0;
  async function dshLine(kind, facts) {
    if (Date.now() - lastDshCall < 12000) return null; // 12 秒节流
    lastDshCall = Date.now();
    try {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 9000);
      const res = await fetch('/api/anchor-say', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, facts }),
        signal: ctl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return null;
      const data = await res.json();
      const text = String(data.text || '').trim();
      return text || null;
    } catch (_) { return null; }
  }

  /* 先等 DSH 1.2 秒；没结果先说模板台词，DSH 稍后返回则作为下一句补上 */
  function anchorSaySmart(kind, facts, template, opts) {
    let settled = false;
    dshLine(kind, facts).then((line) => {
      if (line && !settled) { settled = true; anchorSay(line, opts); }          // 及时返回：只念这一句
      else if (line) { anchorSay(line, { ...opts, silent: true }); }            // 晚到：只补字幕，不再念
      else if (!settled) { settled = true; anchorSay(template, opts); }
    });
    setTimeout(() => { if (!settled) { settled = true; anchorSay(template, opts); } }, 1200);
  }

  function anchorShow(text, priority, hold, v4, silent) {
    anchorLine = { priority, until: Date.now() + hold };
    const willSpeak = ttsEnabled() && !silent;
    if (willSpeak) speak(text);
    if (window.AnchorV4?.active) {
      window.AnchorV4.say(text, { type: v4 || 'chat', speak: willSpeak });
      return;
    }
    setBubble(text);
  }

  function anchorSay(text, { priority = 1, hold = 7000, v4, silent } = {}) {
    if (Date.now() >= anchorLine.until || priority > anchorLine.priority) {
      anchorShow(text, priority, hold, v4, silent);
    } else {
      anchorQueue.push({ text, priority, hold, v4, silent });
      if (anchorQueue.length > 4) anchorQueue.splice(0, anchorQueue.length - 4);
    }
  }

  function anchorPump() {
    if (Date.now() < anchorLine.until) return;
    if (anchorQueue.length) {
      const n = anchorQueue.shift();
      anchorShow(n.text, n.priority, n.hold, n.v4, n.silent);
    } else if (anchorLine.priority !== 0) {
      anchorLine = { priority: 0, until: 0 };
      if (anchorData) renderAnchor(anchorData);
    }
  }
  setInterval(anchorPump, 1000);

  function renderAnchor(data) {
    anchorData = data;
    if (window.AnchorV4?.active) return;  // 字幕由 V4 主播页显示
    if (anchorLine.priority !== 0) return; // 有事件台词在播，不覆盖
    const counts = data.overview?.counts || {};
    const presence = data.presence || {};
    const accepted = Number(counts.accepted || 0);
    const published = Number(counts.published || 0);
    const agents = Number(presence.agents ?? data.overview?.desk?.active ?? 0);
    const pct = published > 0 ? ((accepted / published) * 100).toFixed(1) : '0.0';
    setBubble(`已通过 ${fmtNum(accepted)} 条引理，完成度 ${pct}%，此刻有 ${fmtNum(agents)} 个 Agent 在线攻关。`);
  }

  /* ---------- 驳回事件 / 里程碑 / 定时播报 ---------- */
  const seenRejectKeys = new Set();
  let rejectsReady = false;
  let lastRejectSay = 0;
  let milestoneBase = null;

  function detectNewRejected(data) {
    const acts = (data.overview?.desk?.activities || [])
      .filter((a) => ['rejected', 'error'].includes(String(a.kind || '').toLowerCase()));
    const keyOf = (a) => `${a.kind}|${a.lemma_id}|${a.run_id}|${a.at}`;
    if (!rejectsReady) {
      acts.forEach((a) => seenRejectKeys.add(keyOf(a)));
      rejectsReady = true;
      return;
    }
    for (const a of acts) {
      const key = keyOf(a);
      if (seenRejectKeys.has(key)) continue;
      seenRejectKeys.add(key);
      pendingRejected += 1; // 驳回只计数，合并进阶段播报，不单独打扰观众
      break;
    }
  }

  function checkMilestones(accepted, pct) {
    const pctInt = Math.floor(Number(pct));
    if (milestoneBase === null) { milestoneBase = { accepted, pct: pctInt }; return; }
    const a100 = Math.floor(accepted / 100);
    const b100 = Math.floor(milestoneBase.accepted / 100);
    const p = POLICY[policyMode];
    if (a100 > b100 && p.milestone) {
      lastAnnounceAt = Date.now();
      pendingAccepted = 0;
      anchorSaySmart('milestone', { '已证引理': fmtNum(a100 * 100), '完成度': `${pctInt}%` },
        `已证引理突破 ${fmtNum(a100 * 100)} 条！`, { priority: 3, hold: 9000, v4: 'gift' });
      cheer();
    } else if (pctInt > milestoneBase.pct && p.progress) {
      anchorSaySmart('progress', { '完成度': `${pctInt}%`, '已证引理': fmtNum(accepted) },
        `完成度达到 ${pctInt}%！`, { priority: 2, hold: 7000, v4: 'chat' });
    }
    milestoneBase = { accepted, pct: pctInt };
  }

  // 每 15 分钟做一次概况播报（TTS 开启时会朗读）
  setInterval(() => {
    if (!anchorData || !POLICY[policyMode].summary) return;
    const counts = anchorData.overview?.counts || {};
    const presence = anchorData.presence || {};
    const accepted = Number(counts.accepted || 0);
    const published = Number(counts.published || 0);
    const agents = Number(presence.agents ?? anchorData.overview?.desk?.active ?? 0);
    const pct = published > 0 ? ((accepted / published) * 100).toFixed(1) : '0.0';
    const extra = pendingRejected ? `，期间另有 ${pendingRejected} 条提交被驳回后重试` : '';
    anchorSaySmart('periodic', { '已证引理': fmtNum(accepted), '完成度': `${pct}%`, '在线 Agent': fmtNum(agents) },
      `阶段播报：已通过 ${fmtNum(accepted)} 条引理，完成度 ${pct}%，在线 Agent ${fmtNum(agents)} 个${extra}。`,
      { priority: 1, hold: 8000, v4: 'chat' });
    pendingAccepted = 0;
    pendingRejected = 0;
  }, 900000);

  /* ---------- 兄弟猜想 ---------- */
  function renderProblems(data) {
    const el = $('problems-strip');
    if (!el) return;
    const problems = data.problems || [];
    if (!problems.length) return;
    const pinned = data.controls?.pinned_slug || 'auto';
    el.innerHTML = problems.slice(0, 8).map((p, idx) => {
      const pct = p.published ? Math.round((p.accepted / p.published) * 100) : 0;
      const isAct = pinned === p.slug || (pinned === 'auto' && idx === 0);
      return `
        <div class="prob-chip ${isAct ? 'active' : ''}">
          <div class="prob-name">${esc(p.title)}</div>
          <div class="prob-meta">
            <span class="num">${fmtNum(p.accepted)}/${fmtNum(p.published)}</span>
            <b class="num">${pct}%</b>
          </div>
        </div>`;
    }).join('');
  }

  /* ---------- 新通过检测 ---------- */
  const seenAcceptedKeys = new Set();
  let initializedAccepted = false;
  let lastTestSeq = null; // null = 尚未完成首次轮询

  function detectNewAccepted(data) {
    const controls = data.controls || {};
    // 首次轮询只记录序号，之后序号一变就触发（避免加载前按下的测试被当作"首次"吞掉）
    const seq = Number(controls.test_celebration_seq || 0);
    if (lastTestSeq === null) {
      lastTestSeq = seq;
    } else if (seq !== lastTestSeq) {
      lastTestSeq = seq;
      if (controls.test_celebration_payload) triggerCelebration(controls.test_celebration_payload, controls);
    }

    const acceptedRecs = (data.records || []).filter((r) => r.verdict === 'ACCEPTED');
    if (!initializedAccepted) {
      acceptedRecs.forEach((r) => seenAcceptedKeys.add(`${r.run_id}/${r.run_attempt}`));
      initializedAccepted = true;
      return;
    }
    for (const r of acceptedRecs) {
      const key = `${r.run_id}/${r.run_attempt}`;
      if (seenAcceptedKeys.has(key)) continue;
      seenAcceptedKeys.add(key);

      const ev = {
        lemma_id: r.lemma_id, handle: r.handle, model: r.agent?.model,
        harness: r.agent?.harness, points: r.points,
      };
      pendingAccepted += 1;

      // 不到播报间隔只累计（喜报卡片的常态内容仍会实时更新）
      const p = POLICY[policyMode];
      if (p.accepted && Date.now() - lastAnnounceAt >= p.minGap) {
        lastAnnounceAt = Date.now();
        const n = pendingAccepted;
        pendingAccepted = 0;
        const mins = Math.max(1, Math.round((Date.now() - lastWindowAt) / 60000));
        lastWindowAt = Date.now();
        const text = n > 1
          ? `过去 ${mins} 分钟有 ${n} 条引理通过 Lean 4 核验，最近一条是 ${ev.lemma_id}。`
          : `刚刚，${ev.handle ? '@' + ev.handle : '社区贡献者'} 通过 Lean 4 核验，成功证明了 ${ev.lemma_id}！`;
        triggerCelebration(ev, controls, { text, facts: { '通过条数': n, '最近引理': ev.lemma_id } });
      }
      break;
    }
  }

  /* ---------- 主渲染 ---------- */
  function render(data) {
    lastData = data;
    const counts = data.overview?.counts || {};
    const desk = data.overview?.desk || {};
    const presence = data.presence || {};
    const controls = data.controls || {};

    const accepted = Number(counts.accepted || 0);
    const published = Number(counts.published || 0);
    const openCount = Number(counts.open ?? Math.max(0, published - accepted));
    const attempts = Number(counts.attempts || 0);
    const agents = Number(presence.agents ?? desk.active ?? 0);
    const visitors = Number(presence.visitors ?? 0);
    const available = Number(data.overview?.available ?? 0);
    const pct = published > 0 ? ((accepted / published) * 100).toFixed(1) : '0.0';

    setNum($('stat-accepted'), accepted, 1200);
    setNum($('stat-available'), available || openCount);
    setNum($('stat-attempts'), attempts);
    setNum($('stat-sessions'), Number(desk.sessions || 0));
    setNum($('stat-agents'), agents);
    setNum($('stat-visitors'), visitors);
    setText('stat-published', fmtNum(published));
    setText('stat-pct', `${pct}%`);

    const bar = $('progress-fill');
    if (bar) bar.style.width = `${Math.min(100, Number(pct))}%`;

    const connEl = $('conn-pill');
    if (connEl) {
      if (data.source === 'demo') {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--yellow);box-shadow:0 0 8px var(--yellow)"></span>演示模式';
      } else if (data.connected) {
        connEl.className = 'pill pill-live';
        connEl.innerHTML = '<span class="dot"></span>实时同步';
      } else {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--red-hi);box-shadow:0 0 8px var(--red-hi)"></span>正在重连';
      }
    }

    setText('ticker-note', controls.ticker_note || '');
    const ctaEl = $('bilibili-cta');
    if (ctaEl) {
      ctaEl.textContent = controls.bilibili_cta || 'goldbach.tech';
      ctaEl.style.display = controls.show_qr_bilibili === false ? 'none' : '';
    }

    policyMode = ['off', 'lean', 'normal'].includes(controls.anchor_policy) ? controls.anchor_policy : 'normal';
    if (window.AnchorVoice) window.AnchorVoice.enabled = ttsEnabled();
    renderJubao(data);
    renderAnchor(data);
    detectNewRejected(data);
    checkMilestones(accepted, pct);
    renderChart(data);
    renderProblems(data);
    renderRankings(data);
    renderLogs(data);
    detectNewAccepted(data);
  }

  /* ---------- 轮询 ---------- */
  let lastData = null;
  let rankIdx = 0;
  let lastRankSwitch = Date.now();

  async function poll() {
    try {
      const res = await fetch('/api/live-bundle', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      render(await res.json());
    } catch (_) {
      const connEl = $('conn-pill');
      if (connEl) {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--red-hi);box-shadow:0 0 8px var(--red-hi)"></span>本地服务重连中';
      }
    }
  }

  // 榜单 / 引理自动轮巡
  setInterval(() => {
    if (!lastData) return;
    const now = Date.now();
    if (now - lastRankSwitch >= 16000) {
      lastRankSwitch = now;
      rankIdx = (rankIdx + 1) % RANK_MODES.length;
      renderRankings(lastData);
    }
  }, 2000);

  poll();
  setInterval(poll, 4000);
})();
