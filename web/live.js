(() => {
  'use strict';

  const LAYOUT = document.body.dataset.layout || 'bilibili'; // 'bilibili' | 'douyin'
  const PARAMS = new URLSearchParams(window.location.search);
  const STAGE_W = LAYOUT === 'douyin' ? 1080 : 1920;
  const STAGE_H = LAYOUT === 'douyin' ? 1920 : 1080;

  const RANK_MODES = [
    { key: 'models', label: '模型战绩榜', sub: '大模型数学证明积分' },
    { key: 'hour', label: '近1小时冲榜', sub: '活跃贡献者冲刺' },
    { key: 'harnesses', label: 'Agent 工具榜', sub: '编程与推理框架对比' },
    { key: 'all_time', label: '总贡献榜', sub: '全站累计积分' },
  ];

  const HARNESS_LABELS = {
    'codex': 'Codex',
    'claude-code': 'Claude Code',
    'cursor': 'Cursor',
    'gemini-cli': 'Gemini CLI',
    'opencode': 'OpenCode',
    'kimi-code': 'Kimi Code',
    'qwen-code': 'Qwen Code',
    'trae': 'TRAE',
    'github-copilot': 'GitHub Copilot',
  };

  let lastData = null;
  let rankIdx = 0;
  let lemmaIdx = 0;
  let lastRankSwitch = Date.now();
  let lastLemmaSwitch = Date.now();
  let seenAcceptedKeys = new Set();
  let initializedAccepted = false;
  let lastTestSeq = 0;
  let celebrationTimer = null;
  let audioCtx = null;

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

  function fitStage() {
    const stage = document.getElementById('stage');
    if (!stage) return;
    const scale = Math.min(window.innerWidth / STAGE_W, window.innerHeight / STAGE_H);
    stage.style.transform = `translate(-50%, -50%) scale(${scale})`;
  }
  window.addEventListener('resize', fitStage);
  fitStage();

  function updateClock() {
    const el = document.getElementById('live-clock');
    if (!el) return;
    const now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    el.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }
  setInterval(updateClock, 1000);
  updateClock();

  function playChime() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!audioCtx) audioCtx = new Ctx();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const notes = [523.25, 659.25, 783.99, 1046.5];
      notes.forEach((freq, i) => {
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

  function triggerCelebration(ev, controls) {
    const box = document.getElementById('celebration');
    if (!box) return;
    const titleEl = document.getElementById('celebration-title');
    const descEl = document.getElementById('celebration-desc');

    const who = ev.handle || '社区贡献者';
    const model = ev.model && ev.model !== 'unknown' ? ` · 模型 ${ev.model}` : '';
    const pts = ev.points ? ` · +${ev.points} 分` : '';
    titleEl.textContent = 'Lean 4.36.0 权威核验通过！';
    descEl.textContent = `${who}${model} 攻克 ${ev.lemma_id}${pts}`;

    box.classList.add('show');
    clearTimeout(celebrationTimer);
    celebrationTimer = setTimeout(() => box.classList.remove('show'), 8000);

    const muted = PARAMS.has('mute') && PARAMS.get('mute') !== '0';
    const soundOn = muted ? false : Boolean(controls?.sound_enabled ?? true);
    // 静音的页面（导播台预览、另一路画面）不再朗读，避免两路同时出声
    const ttsOn = !muted && (PARAMS.get('tts') === '1' || Boolean(controls?.tts_enabled));
    if (soundOn) playChime();
    if (ttsOn) {
      speakZh(`刚刚，${who}通过 Lean 4 核验，成功证明引理 ${ev.lemma_id}`);
    }
  }

  function renderChart(series) {
    const svg = document.getElementById('telemetry-chart');
    if (!svg) return;
    const data = Array.isArray(series) && series.length ? series : [];
    const W = 960;
    const H = 140;
    const padL = 32;
    const padR = 16;
    const padT = 14;
    const padB = 26;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    if (!data.length) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" fill="#6f857a" text-anchor="middle" font-size="14">等待实时遥测采样...</text>`;
      return;
    }

    const maxBar = Math.max(4, ...data.map(d => (d.accepted || 0) + (d.rejected || 0) + (d.claimed || 0)));
    const maxAgents = Math.max(5, ...data.map(d => d.agents || 0));
    const slotW = innerW / data.length;
    const barW = Math.max(12, Math.min(34, slotW * 0.48));

    let out = '';
    // Grid lines
    for (let i = 0; i <= 3; i++) {
      const y = padT + (innerH * i) / 3;
      out += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(227,197,128,0.10)" stroke-dasharray="4 4"/>`;
    }

    // Stacked bars: claimed/active (dim gold), rejected (red), accepted (green)
    const linePts = [];
    data.forEach((d, idx) => {
      const cx = padL + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const accH = ((d.accepted || 0) / maxBar) * innerH;
      const rejH = ((d.rejected || 0) / maxBar) * innerH;
      const clmH = ((d.claimed || 0) / maxBar) * innerH;

      let y = padT + innerH;
      if (clmH > 0) {
        y -= clmH;
        out += `<rect x="${x}" y="${y}" width="${barW}" height="${clmH}" rx="2" fill="rgba(227,197,128,0.28)"/>`;
      }
      if (rejH > 0) {
        y -= rejH;
        out += `<rect x="${x}" y="${y}" width="${barW}" height="${rejH}" rx="2" fill="rgba(248,113,113,0.62)"/>`;
      }
      if (accH > 0) {
        y -= accH;
        out += `<rect x="${x}" y="${y}" width="${barW}" height="${accH}" rx="2" fill="rgba(74,222,128,0.88)"/>`;
      }

      const ay = padT + innerH - ((d.agents || 0) / maxAgents) * innerH;
      linePts.push([cx, ay]);

      if (idx % 2 === 0 || idx === data.length - 1) {
        out += `<text x="${cx}" y="${H - 6}" fill="#7f968b" text-anchor="middle" font-size="11" font-family="monospace">${esc(d.label)}</text>`;
      }
    });

    // Active agents line (Xiaomi MiMo style glowing polyline)
    if (linePts.length >= 2) {
      const dPath = linePts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
      const areaPath = `${dPath} L${linePts[linePts.length - 1][0].toFixed(1)},${padT + innerH} L${linePts[0][0].toFixed(1)},${padT + innerH} Z`;
      out += `<path d="${areaPath}" fill="rgba(94,234,212,0.08)"/>`;
      out += `<path d="${dPath}" fill="none" stroke="#5eead4" stroke-width="2.5" stroke-linejoin="round"/>`;
      const last = linePts[linePts.length - 1];
      out += `<circle cx="${last[0]}" cy="${last[1]}" r="5" fill="#5eead4"/>`;
      out += `<circle cx="${last[0]}" cy="${last[1]}" r="10" fill="rgba(94,234,212,0.24)"/>`;
    }

    svg.innerHTML = out;
  }

  function renderRankings(data) {
    const listEl = document.getElementById('ranking-list');
    const titleEl = document.getElementById('ranking-title');
    const tabsEl = document.getElementById('ranking-tabs');
    if (!listEl) return;

    const pinned = data.controls?.pinned_ranking || 'auto';
    let modeObj = RANK_MODES[rankIdx % RANK_MODES.length];
    if (pinned !== 'auto') {
      const found = RANK_MODES.find(m => m.key === pinned);
      if (found) modeObj = found;
    }

    const rankings = data.rankings || {};
    let items = rankings[modeObj.key] || [];
    // If hour leaderboard is empty right now, fall back to models cleanly
    if (!items.length && pinned === 'auto') {
      const fallback = RANK_MODES.find(m => (rankings[m.key] || []).length > 0);
      if (fallback) {
        modeObj = fallback;
        items = rankings[fallback.key] || [];
      }
    }

    if (titleEl) titleEl.textContent = modeObj.label;
    if (tabsEl) {
      tabsEl.innerHTML = RANK_MODES.map(m =>
        `<span class="rtab ${m.key === modeObj.key ? 'active' : ''}">${esc(m.label.replace('榜', ''))}</span>`
      ).join('');
    }

    const limit = LAYOUT === 'douyin' ? 5 : 6;
    const shown = items.slice(0, limit);
    if (!shown.length) {
      listEl.innerHTML = '<li class="rank-item"><span class="rank-pos">-</span><div class="rank-name">等待排行榜数据...</div><div class="rank-score"><strong>—</strong></div></li>';
      return;
    }

    const maxScore = Math.max(1, ...shown.map(it => Number(it.points ?? it.accepted ?? 1)));
    listEl.innerHTML = shown.map((it, idx) => {
      const rawName = it.zhihu?.name || it.handle || it.name || 'unknown';
      const displayName = HARNESS_LABELS[rawName] || rawName;
      const score = Number(it.points ?? it.accepted ?? 0);
      const pct = Math.max(8, Math.round((score / maxScore) * 100));
      const subParts = [];
      if (it.accepted != null) subParts.push(`${fmtNum(it.accepted)} 条通过`);
      if (it.provider && it.provider !== 'unknown') subParts.push(it.provider);
      if (it.cuts) subParts.push(`${it.cuts} 拆题`);
      if (it.latest_accepted_at) subParts.push(relTime(it.latest_accepted_at));
      const topCls = idx < 3 ? `top-${idx + 1}` : '';
      return `
        <li class="rank-item ${topCls}">
          <div class="rank-bar-bg" style="width:${pct}%"></div>
          <span class="rank-pos">${idx + 1}</span>
          <div class="rank-name">
            ${esc(displayName)}
            ${subParts.length ? `<span class="rank-sub">${esc(subParts.join(' · '))}</span>` : ''}
          </div>
          <div class="rank-score">
            <strong>+${fmtNum(score)}</strong>
            <small>${it.points != null ? '积分' : '引理'}</small>
          </div>
        </li>
      `;
    }).join('');
  }

  function renderLogs(data) {
    const listEl = document.getElementById('log-list');
    if (!listEl) return;

    const activities = data.overview?.desk?.activities || [];
    const records = data.records || [];

    // Build lookup of run_id -> agent attribution from records
    const byRun = new Map();
    for (const r of records) {
      if (r.run_id != null) byRun.set(String(r.run_id), r);
    }

    // Prefer rich combined timeline: prioritize active/verdict events over noisy superseded releases
    let rows = [];
    if (activities.length) {
      const allRows = activities.map(ev => {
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
      const interesting = allRows.filter(r => r.kind !== 'released' && r.kind !== 'expired');
      rows = interesting.length >= 4 ? interesting : allRows;
    } else if (records.length) {
      rows = records.map(r => ({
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

    const limit = LAYOUT === 'douyin' ? 4 : 7;
    const shown = rows.slice(0, limit);
    if (!shown.length) {
      listEl.innerHTML = '<li class="log-row"><span class="log-tag">WAIT</span><div class="log-main"><div class="log-lemma">正在同步 Jenkins Lean 4 核验流...</div></div><span class="log-time">—</span></li>';
      return;
    }

    const TAG_MAP = {
      accepted: 'PASSED',
      rejected: 'REJECT',
      error: 'ERROR',
      checking: 'VERIFY',
      submitted: 'SUBMIT',
      claimed: 'CLAIM',
      released: 'RELEASE',
      expired: 'EXPIRE',
    };

    listEl.innerHTML = shown.map(row => {
      const cls = ['accepted', 'rejected', 'error', 'checking', 'claimed', 'submitted'].includes(row.kind)
        ? row.kind : 'claimed';
      const tag = TAG_MAP[row.kind] || row.kind.toUpperCase().slice(0, 6);
      const meta = [];
      if (row.handle) meta.push(`@${row.handle}`);
      if (row.model && row.model !== 'unknown') meta.push(row.model);
      if (row.harness && row.harness !== 'unknown') meta.push(HARNESS_LABELS[row.harness] || row.harness);
      if (row.reason) meta.push(row.reason);
      if (!meta.length && row.run_id) meta.push(`Jenkins #${row.run_id}`);
      return `
        <li class="log-row ${cls}">
          <span class="log-tag">${esc(tag)}</span>
          <div class="log-main">
            <div class="log-lemma">${esc(row.lemma_id)}</div>
            <div class="log-agent">${esc(meta.join(' · ') || '匿名 Agent 作业')}</div>
          </div>
          <span class="log-time">${esc(row.at ? relTime(row.at) : (row.run_id ? `#${row.run_id}` : ''))}</span>
        </li>
      `;
    }).join('');
  }

  function renderLemma(data) {
    const idEl = document.getElementById('lemma-id');
    const plainEl = document.getElementById('lemma-plain');
    const briefEl = document.getElementById('lemma-brief');
    const leanEl = document.getElementById('lemma-lean');
    const badgeEl = document.getElementById('lemma-badges');
    if (!idEl) return;

    const lemmas = data.lemmas || [];
    if (!lemmas.length) {
      idEl.textContent = 'Strong-Goldbach-Conjecture';
      plainEl.textContent = '每个不小于 4 的偶数，都可以写成两个素数之和。';
      if (briefEl) briefEl.textContent = '数学家拆解研究路线与目标引理，全球 AI Agent 并行认领，由 Jenkins 隔离环境使用固定版本 Lean 4.36.0 与 Mathlib 权威核验。';
      leanEl.innerHTML = highlightLean('theorem strong_goldbach : ∀ n : ℕ, 4 ≤ n → Even n → ∃ p q, Nat.Prime p ∧ Nat.Prime q ∧ p + q = n');
      badgeEl.innerHTML = '<span class="badge badge-gold">主目标猜想</span>';
      return;
    }

    const item = lemmas[lemmaIdx % lemmas.length];
    idEl.textContent = item.id || 'L-goldbach';
    const plain = typeof item.plain_statement === 'object'
      ? (item.plain_statement.zh || item.plain_statement.en)
      : (item.plain_statement || item.title || '形式化数学引理');
    const brief = typeof item.brief === 'object'
      ? (item.brief.zh || item.brief.en)
      : (item.brief || '');

    plainEl.textContent = plain;
    if (briefEl) briefEl.textContent = brief || '社区成员与 AI Agent 协同攻关此引理，提交后由 Lean 4.36.0 零人工干预自动判题。';
    leanEl.innerHTML = highlightLean(item.statement || '');

    const badges = [];
    if (item.proved) {
      badges.push('<span class="badge badge-pass">已通过 Lean 核验</span>');
    } else if (item.assignment === 'checking') {
      badges.push('<span class="badge badge-check">Jenkins 核验中</span>');
    } else if (item.assignment) {
      badges.push('<span class="badge badge-gold">Agent 攻关中</span>');
    } else {
      badges.push('<span class="badge badge-gold">开放可领取</span>');
    }
    if (item.points) badges.push(`<span class="badge badge-gold">${item.points} 分</span>`);
    badgeEl.innerHTML = badges.join('');
  }

  function renderProblems(data) {
    const el = document.getElementById('problems-strip');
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
            <span class="num">${pct}%</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function detectNewAccepted(data) {
    const controls = data.controls || {};
    if (controls.test_celebration_seq && controls.test_celebration_seq !== lastTestSeq) {
      const isFirst = lastTestSeq === 0;
      lastTestSeq = controls.test_celebration_seq;
      if (!isFirst && controls.test_celebration_payload) {
        triggerCelebration(controls.test_celebration_payload, controls);
      }
    }

    const records = data.records || [];
    const acceptedRecs = records.filter(r => r.verdict === 'ACCEPTED');
    if (!initializedAccepted) {
      acceptedRecs.forEach(r => seenAcceptedKeys.add(`${r.run_id}/${r.run_attempt}`));
      initializedAccepted = true;
      return;
    }

    for (const r of acceptedRecs) {
      const key = `${r.run_id}/${r.run_attempt}`;
      if (!seenAcceptedKeys.has(key)) {
        seenAcceptedKeys.add(key);
        triggerCelebration({
          lemma_id: r.lemma_id,
          handle: r.handle,
          model: r.agent?.model,
          harness: r.agent?.harness,
          points: r.points,
        }, controls);
        break;
      }
    }
  }

  function render(data) {
    lastData = data;
    const counts = data.overview?.counts || {};
    const desk = data.overview?.desk || {};
    const presence = data.presence || {};
    const controls = data.controls || {};

    const accepted = Number(counts.accepted || 0);
    const published = Number(counts.published || 1154);
    const openCount = Number(counts.open ?? Math.max(0, published - accepted));
    const attempts = Number(counts.attempts || 0);
    const agents = Number(presence.agents ?? desk.active ?? 0);
    const visitors = Number(presence.visitors ?? 0);
    const available = Number(data.overview?.available ?? 0);
    const pct = published > 0 ? ((accepted / published) * 100).toFixed(1) : '0.0';

    const setText = (id, val) => {
      const el = document.getElementById(id);
      if (el) el.textContent = val;
    };

    setText('stat-accepted', fmtNum(accepted));
    setText('stat-published', fmtNum(published));
    setText('stat-pct', `${pct}%`);
    setText('stat-agents', fmtNum(agents));
    setText('stat-visitors', fmtNum(visitors));
    setText('stat-attempts', fmtNum(attempts));
    setText('stat-available', fmtNum(available || openCount));
    setText('stat-sessions', fmtNum(desk.sessions || 0));

    const bar = document.getElementById('progress-fill');
    if (bar) bar.style.width = `${Math.min(100, Number(pct))}%`;

    const connEl = document.getElementById('conn-pill');
    if (connEl) {
      if (data.source === 'demo') {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--amber);box-shadow:0 0 8px var(--amber)"></span> 演示模式 (--demo)';
      } else if (data.connected) {
        connEl.className = 'pill pill-live';
        connEl.innerHTML = '<span class="dot"></span> 实时同步中 · Lean 4.36.0';
      } else {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--red)"></span> 正在重连上游...';
      }
    }

    setText('ticker-note', controls.ticker_note || '');
    const ctaEl = document.getElementById('bilibili-cta');
    if (ctaEl) {
      ctaEl.textContent = controls.bilibili_cta || 'www.goldbach.tech';
      ctaEl.style.display = controls.show_qr_bilibili === false ? 'none' : '';
    }

    const guidesEl = document.getElementById('dy-guide-overlay');
    if (guidesEl) {
      const showGuides = PARAMS.get('guides') === '1' || Boolean(controls.show_guides_douyin);
      guidesEl.classList.toggle('visible', showGuides);
    }

    renderChart(data.timeseries);
    renderProblems(data);
    renderRankings(data);
    renderLogs(data);
    renderLemma(data);
    detectNewAccepted(data);
  }

  async function poll() {
    try {
      const res = await fetch('/api/live-bundle', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      render(data);
    } catch (_) {
      const connEl = document.getElementById('conn-pill');
      if (connEl) {
        connEl.className = 'pill pill-warn';
        connEl.innerHTML = '<span class="dot" style="background:var(--red)"></span> 本地服务重连中...';
      }
    }
  }

  // Smooth auto-carousel timers
  setInterval(() => {
    if (!lastData) return;
    const now = Date.now();
    if (now - lastRankSwitch >= 16000) {
      lastRankSwitch = now;
      rankIdx = (rankIdx + 1) % RANK_MODES.length;
      renderRankings(lastData);
    }
    if (now - lastLemmaSwitch >= 22000) {
      lastLemmaSwitch = now;
      lemmaIdx += 1;
      renderLemma(lastData);
    }
  }, 2000);

  poll();
  setInterval(poll, 4000);
})();
