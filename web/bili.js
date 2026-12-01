(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const modes = [
    ['hour', '近1小时', '近 1 小时激战榜'],
    ['all_time', '累计贡献', '累计贡献激战榜'],
    ['models', '模型战绩', '模型战绩激战榜'],
    ['providers', '模型厂商', '模型厂商激战榜'],
  ];
  const speed = Number(getComputedStyle(document.documentElement).getPropertyValue('--rank-speed')) || 32;
  const PERIODIC_MS = 120000; // Strictly once per 2 minutes (5 slots = 10-minute cycle)
  const LEAN_SPEED = 24;

  let data = null;
  let current = -1;
  let state = 'waiting';
  let elapsed = 0;
  let offset = 0;
  let lastFrame = 0;
  let pin = 'auto';
  let lastTest = null;
  let hideTimer = null;

  // Focus & Lean looping scroll state
  let focusIdx = 0;
  let lastFocusId = '';
  let lastFocusSwitch = Date.now();
  let leanState = 'top';
  let leanElapsed = 0;
  let leanOffset = 0;

  // Track minute-over-minute accepted count for clean 1-minute summaries (NO 25s spam!)
  let minuteBaselineAccepted = null;
  let lastSeenAcceptedTitle = '';

  // Strict Single-Track Priority Queue & Conflict Resolution
  // P1: gift / listening (highest) -> P2: chat (danmaku QA) -> P3: follow / test -> P4: 1-min periodic (yields!)
  const PRIO = { music: 2, gift: 1, listening: 1, chat: 2, follow: 3, test: 3, periodic: 4 };
  const BADGE_LABEL = {
    gift: '礼物致谢',
    music: '点歌播报',
    listening: '连麦互动',
    chat: '弹幕答疑',
    follow: '欢迎关注',
    test: '核验快报',
    periodic: '定时播报',
  };
  let speechQueue = [];
  let speakingJob = null;
  let lastPeriodicAt = 0;
  let lastInteractionSeq = -1;
  let greeted = false;
  let broadcastTurn = 0;
  let giftVarIdx = 0;
  let followVarIdx = 0;
  let recentDanmaku = [];

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  // Clean integer display without commas
  const fmt = n => {
    if (n === null || n === undefined || n === '' || !Number.isFinite(Number(n))) return '—';
    const num = Number(n);
    return Number.isInteger(num) ? String(num) : String(Number(num.toFixed(2)));
  };

  function pickZh(v) {
    if (!v) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'object') return String(v.zh || v.en || v.title || v.text || '');
    return String(v);
  }

  function clean(v) {
    return pickZh(v)
      .replace(/\bL-[A-Za-z0-9_.-]+\s*的/gi, '哥德巴赫子命题的')
      .replace(/\bL-[A-Za-z0-9_.-]+\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatMathHtml(raw) {
    let s = esc(clean(raw));
    s = s.replace(/&lt;=/g, '≤').replace(/&gt;=/g, '≥').replace(/!=/g, '≠').replace(/-&gt;/g, '→');
    s = s.replace(/([A-Za-z0-9\)\u03b1-\u03c9])\^\(([^()]+)\)/g, (_, base, exp) => {
      const b = /^[A-Za-z\u03b1-\u03c9]$/.test(base) ? `<span class="math-var">${base}</span>` : base;
      return `<span class="math-expr">${b}<sup>${exp}</sup></span>`;
    });
    s = s.replace(/([A-Za-z0-9\)\u03b1-\u03c9])\^([A-Za-z0-9+-]+)/g, (_, base, exp) => {
      const b = /^[A-Za-z\u03b1-\u03c9]$/.test(base) ? `<span class="math-var">${base}</span>` : base;
      return `<span class="math-expr">${b}<sup>${exp}</sup></span>`;
    });
    s = s.replace(/\b([A-Za-z\u03b1-\u03c9])_([A-Za-z0-9]+)/g,
      '<span class="math-expr"><span class="math-var">$1</span><sub>$2</sub></span>');
    s = s.replace(/([εδεθλμσπ])([a-zA-Z])/g, '<span class="math-var">$1$2</span>');
    return s;
  }

  function toSpokenZh(raw) {
    return clean(raw)
      .replace(/([A-Za-z])\^\(1\/3\)/g, '$1的三分之一次方')
      .replace(/([A-Za-z])\^\(1\/2\)/g, '根号$1')
      .replace(/([A-Za-z])\^2/g, '$1的平方')
      .replace(/([A-Za-z])\^3/g, '$1的立方')
      .replace(/([A-Za-z])\^\(([^()]+)\)/g, '$1的$2次方')
      .replace(/([A-Za-z])\^([0-9]+)/g, '$1的$2次方')
      .replace(/<=|≤/g, '小于等于')
      .replace(/>=|≥/g, '大于等于')
      .replace(/ε/g, '艾普西隆')
      .replace(/[（）()\[\]「」]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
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

  function fit() {
    $('stage').style.transform = `translate(-50%, -50%) scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`;
  }
  addEventListener('resize', fit);
  fit();

  function clock() {
    $('clock').textContent = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(new Date());
  }
  clock();
  setInterval(clock, 1000);

  function formatLeanSource(code) {
    let raw = String(code || '').trim();
    if (!raw) {
      return 'theorem strong_goldbach :\n  ∀ n : ℕ, 4 ≤ n → Even n →\n    ∃ p q : ℕ, Nat.Prime p ∧ Nat.Prime q ∧ p + q = n';
    }
    return raw
      .replace(/;\s*(let\s+)/g, ';\n$1')
      .replace(/;\s*(∀|∃)/g, ';\n$1')
      .replace(/\s+→\s+(?=[∀∃])/g, ' →\n  ');
  }

  function highlightLean(code) {
    let s = esc(formatLeanSource(code));
    s = s.replace(/\b(theorem|lemma|def|let|in|fun|by|have|show|where|if|then|else|Prop|Type)\b/g, '<span class="lk">$1</span>');
    s = s.replace(/\b(Nat\.Prime|Nat\.Coprime|Finset\.sum|Finset\.range|Finset|Complex\.exp|Complex\.I|Real\.log|Real\.pi|Real|Complex|ZMod|Even|Odd|Filter|Measure)\b/g, '<span class="lt">$1</span>');
    s = s.replace(/(∀|∃|→|↔|∧|∨|≤|≥|≠|∈|∑|∏|ℕ|ℤ|ℝ|ℂ|:=|=>)/g, '<span class="ls">$1</span>');
    return s;
  }

  function shortTitle(text) {
    const t = clean(text);
    if (!t) return '';
    const first = t.split(/[。；]/)[0].trim();
    return first.length > 36 ? first.slice(0, 35) + '…' : first;
  }

  function brandIcon(raw) {
    const s = String(raw || '').toLowerCase();
    if (/openai|gpt|codex|^o[134]/.test(s)) return 'openai.svg';
    if (/minimax|abab/.test(s)) return 'minimax-color.svg';
    if (/google|gemini/.test(s)) return 'gemini-color.svg';
    if (/deepseek/.test(s)) return 'deepseek-color.svg';
    if (/anthropic|claude/.test(s)) return 'anthropic.svg';
    if (/qwen|alibaba|tongyi/.test(s)) return 'qwen-color.svg';
    if (/kimi|moonshot/.test(s)) return 'kimi-color.svg';
    if (/zhipu|glm|z\.ai/.test(s)) return 'zhipu-color.svg';
    if (/doubao|bytedance|seed/.test(s)) return 'doubao-color.svg';
    if (/hunyuan|tencent/.test(s)) return 'hunyuan-color.svg';
    if (/stepfun/.test(s)) return 'stepfun-color.svg';
    if (/xai|grok/.test(s)) return 'xai.svg';
    if (/meta|llama/.test(s)) return 'meta-color.svg';
    if (/mistral/.test(s)) return 'mistral-color.svg';
    if (/baichuan/.test(s)) return 'baichuan-color.svg';
    if (/cohere/.test(s)) return 'cohere-color.svg';
    return '';
  }

  function safeUrl(u) {
    if (typeof u !== 'string') return '';
    return /^https?:\/\//i.test(u.trim()) ? u.trim() : '';
  }

  function renderAvatar(modeKey, item, displayName) {
    if (modeKey === 'models' || modeKey === 'providers') {
      const ico = brandIcon(`${displayName} ${item.provider || ''}`);
      return ico ? `<img class="rank-icon" src="/assets/models/${ico}" alt="">` : '';
    }
    const handle = String(item.handle || '').trim();
    const zhAvatar = safeUrl(item.zhihu?.avatar_url);
    const primary = `/api/avatar?u=${encodeURIComponent(handle)}&zh=${encodeURIComponent(zhAvatar)}`;
    const fallback = '';
    const letter = esc((displayName || handle || '?').slice(0, 1).toUpperCase());
    if (!primary) return `<span class="rank-avatar">${letter}</span>`;
    const onErr = fallback
      ? `if(!this.dataset.fb){this.dataset.fb='1';this.src='${esc(fallback)}';}else{this.remove();}`
      : `this.remove();`;
    return `<span class="rank-avatar">${letter}<img src="${esc(primary)}" alt="" referrerpolicy="no-referrer" onerror="${onErr}"></span>`;
  }

  function drawRows() {
    const mode = modes[current];
    const items = (data?.rankings?.[mode[0]] || []).slice(0, 20);
    $('ranking-title').textContent = '激战榜';
    $('ranking-tabs').innerHTML = modes
      .map((m, i) => `<button class="${i === current ? 'active' : ''}" data-rank="${i}">${m[1]}</button>`)
      .join('');
    $('rank-indicators').innerHTML = modes
      .map((_, i) => `<i class="${i === current ? 'active' : ''}"></i>`)
      .join('');

    $('ranking-list').innerHTML = items.map((it, i) => {
      const zhName = typeof it.zhihu?.name === 'string' ? it.zhihu.name.trim() : '';
      let displayName = zhName || it.name || it.handle || it.model || it.provider || '匿名贡献者';
      if (mode[0] === 'providers' && displayName === 'unknown') displayName = '未识别厂商';
      const avatarHtml = renderAvatar(mode[0], it, displayName);
      const meta = [
        it.accepted != null ? `${fmt(it.accepted)} 条通过` : null,
        it.provider && it.provider !== 'unknown' ? it.provider : null,
        it.cuts ? `${fmt(it.cuts)} 拆题` : null,
        it.latest_accepted_at ? relTime(it.latest_accepted_at) : null,
      ].filter(Boolean).join(' · ');
      const score = it.points ?? it.score;
      return `
        <li class="rank-row">
          <span class="rank-number">${String(i + 1).padStart(2, '0')}</span>
          ${avatarHtml}
          <div class="rank-main">
            <div class="rank-name">${esc(displayName)}</div>
            ${meta ? `<div class="rank-meta">${esc(meta)}</div>` : ''}
          </div>
          <span class="rank-score">${score == null ? '—' : `${Number(score) > 0 ? '+' : ''}${fmt(score)} 分`}</span>
        </li>
      `;
    }).join('');
    offset = 0;
    $('ranking-list').style.transform = 'translateY(0px)';
  }

  function available(i) { return (data?.rankings?.[modes[i][0]] || []).length > 0; }

  function choose(start) {
    if (pin !== 'auto') {
      const i = modes.findIndex(m => m[0] === pin);
      if (i >= 0 && available(i)) return i;
      return -1;
    }
    for (let n = 0; n < modes.length; n++) {
      const i = (start + n) % modes.length;
      if (available(i)) return i;
    }
    return -1;
  }

  function switchTo(i) {
    if (i < 0) {
      current = -1;
      state = 'waiting';
      $('ranking-title').textContent = '激战榜';
      $('ranking-list').innerHTML = '';
      return;
    }
    current = i;
    drawRows();
    state = 'top';
    elapsed = 0;
  }

  function transition(i) {
    state = 'fade';
    $('ranking-window').classList.add('fade');
    setTimeout(() => {
      switchTo(i);
      $('ranking-window').classList.remove('fade');
    }, 360);
  }

  $('ranking-tabs').addEventListener('click', e => {
    const button = e.target.closest('button');
    if (!button) return;
    const i = Number(button.dataset.rank);
    if (available(i) && i !== current) transition(i);
  });

  function resetLeanScroll() {
    leanState = 'top';
    leanElapsed = 0;
    leanOffset = 0;
    const pre = $('focus-lean');
    if (pre) pre.style.transform = 'translateY(0px)';
    const win = $('lean-window');
    if (win) win.classList.remove('fade');
  }

  function animate(now) {
    if (lastFrame && now - lastFrame < 31) {
      requestAnimationFrame(animate);
      return;
    }
    const dt = Math.min((now - lastFrame) / 1000 || 0, 0.1);
    lastFrame = now;

    if (current >= 0 && state !== 'fade') {
      const max = Math.max(0, $('ranking-list').scrollHeight - $('ranking-window').clientHeight);
      elapsed += dt;
      if (state === 'top' && elapsed >= (current === 0 ? 7 : 5)) {
        elapsed = 0;
        state = max > 4 ? 'down' : 'bottom';
      } else if (state === 'down') {
        offset = Math.min(max, offset + speed * dt);
        $('ranking-list').style.transform = `translateY(${-offset}px)`;
        if (offset >= max) { state = 'bottom'; elapsed = 0; }
      } else if (state === 'bottom' && elapsed >= 3.5) {
        elapsed = 0;
        if (pin !== 'auto') state = 'return';
        else transition(choose((current + 1) % modes.length));
      } else if (state === 'return') {
        offset = Math.max(0, offset - speed * dt * 2);
        $('ranking-list').style.transform = `translateY(${-offset}px)`;
        if (!offset) switchTo(current);
      }
    }

    const leanWin = $('lean-window');
    const leanPre = $('focus-lean');
    if (leanWin && leanPre && leanState !== 'fade') {
      const leanMax = Math.max(0, leanPre.scrollHeight - leanWin.clientHeight);
      if (leanMax > 6) {
        leanElapsed += dt;
        if (leanState === 'top' && leanElapsed >= 2.6) {
          leanElapsed = 0;
          leanState = 'down';
        } else if (leanState === 'down') {
          leanOffset = Math.min(leanMax, leanOffset + LEAN_SPEED * dt);
          leanPre.style.transform = `translateY(${-leanOffset}px)`;
          if (leanOffset >= leanMax) { leanState = 'bottom'; leanElapsed = 0; }
        } else if (leanState === 'bottom' && leanElapsed >= 2.2) {
          leanState = 'fade';
          leanWin.classList.add('fade');
          setTimeout(() => {
            leanOffset = 0;
            leanPre.style.transform = 'translateY(0px)';
            leanWin.classList.remove('fade');
            leanState = 'top';
            leanElapsed = 0;
          }, 360);
        }
      }
    }

    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);

  function renderLiveFeed(d) {
    const listEl = $('live-feed');
    if (!listEl) return;
    const acts = d.overview?.desk?.activities || [];
    const recs = d.records || [];
    const byRun = new Map();
    for (const r of recs) {
      if (r.run_id != null) byRun.set(String(r.run_id), r);
    }

    const lemmaTitleMap = new Map();
    for (const l of (d.lemmas || [])) {
      const t = shortTitle(l.plain_statement || l.title);
      if (l.id && t) lemmaTitleMap.set(l.id, t);
    }

    const interesting = acts.filter(a => !['released', 'expired'].includes(String(a.kind || '').toLowerCase()));
    const source = interesting.length ? interesting : acts;

    const TAG_ZH = {
      accepted: '通过', checking: '核验中', submitted: '新提交',
      claimed: '领题', rejected: '驳回', error: '异常',
    };

    const rows = source.slice(0, 3).map(ev => {
      const kind = String(ev.kind || 'claimed').toLowerCase();
      const rec = ev.run_id != null ? byRun.get(String(ev.run_id)) : null;
      const title = shortTitle(ev.plain_title || rec?.plain_title || lemmaTitleMap.get(ev.lemma_id))
        || '哥德巴赫猜想拆分引理';
      const who = ev.handle ? `@${ev.handle}` : (rec?.agent?.model && rec.agent.model !== 'unknown' ? rec.agent.model : '');
      const meta = [who, relTime(ev.at)].filter(Boolean).join(' · ');
      const tag = TAG_ZH[kind] || '动态';
      const cls = ['accepted', 'checking', 'submitted', 'claimed', 'rejected', 'error'].includes(kind) ? kind : 'claimed';
      return `
        <li class="feed-row">
          <span class="feed-tag ${cls}">${esc(tag)}</span>
          <span class="feed-title">${formatMathHtml(title)}</span>
          <span class="feed-meta">${esc(meta)}</span>
        </li>
      `;
    });

    listEl.innerHTML = rows.length
      ? rows.join('')
      : '<li class="feed-row"><span class="feed-tag checking">同步</span><span class="feed-title">正在同步最新中文命题动态…</span></li>';
  }

  function currentFocusLemma(d) {
    const all = (d?.lemmas || []).filter(l => clean(l.plain_statement) || l.statement);
    const preferred = all.filter(l => l.statement && clean(l.plain_statement));
    const pool = preferred.length ? preferred : all;
    return pool.length ? pool[focusIdx % pool.length] : null;
  }

  function renderFocus(d) {
    const lemma = currentFocusLemma(d);
    const zhPlain = clean(lemma?.plain_statement);
    const zhBrief = clean(lemma?.brief);
    const titleText = shortTitle(zhPlain) || '关键引理的形式化验证';
    const prefix = lemma?.proved ? '已证引理：' : '正在攻克：';

    $('focus-title').innerHTML = esc(prefix) + formatMathHtml(titleText);
    $('focus-description').innerHTML = formatMathHtml(
      zhBrief || zhPlain || '社区 AI 协作将关键路径拆分为可由 Lean 4 独立核验的引理模块。'
    );
    $('focus-state').textContent = lemma?.proved
      ? '已通过 Lean 4 核验'
      : (lemma?.assignment === 'checking' ? 'Jenkins 核验中' : '社区 Agent 攻关中');
    $('focus-points').textContent = lemma?.points ? `分值 +${fmt(lemma.points)} 分` : 'Lean 4.36.0';

    const fid = lemma?.id || titleText;
    if (fid !== lastFocusId) {
      lastFocusId = fid;
      $('focus-lean').innerHTML = highlightLean(lemma?.statement || '');
      resetLeanScroll();
    }
  }

  /* ==================== Clean, Fast, Conflict-Free Speech Queue ==================== */
  function liveFactsSnapshot() {
    const c = data?.overview?.counts || {};
    const a = data?.presence?.agents ?? data?.overview?.desk?.active;
    const avail = data?.overview?.available ?? c.open;
    const lemma = currentFocusLemma(data);
    const song = typeof window !== 'undefined' ? window.__goldbachCurrentSong : null;
    const songText = song?.title ? `《${song.title}》${song.artist ? ' - ' + song.artist : ''}` : '';
    return {
      public_models: (data?.rankings?.models || []).slice(0,15).map(it => ({name: it.name || it.model, points: it.points ?? it.score ?? 0, accepted: it.accepted ?? 0})),
      public_providers: (data?.rankings?.providers || []).slice(0,15).map(it => ({name: it.name || it.provider, points: it.points ?? it.score ?? 0, accepted: it.accepted ?? 0})),
      已通过引理: fmt(c.accepted),
      活跃Agent: fmt(a),
      可领取任务: fmt(avail),
      当前焦点命题: shortTitle(lemma?.plain_statement) || '哥德巴赫关键引理',
      当前歌曲: songText,
      最近公屏: recentDanmaku.slice(-3),
    };
  }

  /* Laplace knowledge-backed speech */
  async function resolveAnchorScript(kind, question, facts, fallbackText, user = '') {
    facts = {...liveFactsSnapshot(), ...facts};
    const guarded = window.HostPolicy.answer(question, facts);
    if (guarded) return { text: guarded, mood: 'warm' };
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 14000);
      const res = await fetch('/api/anchor-say', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, question: question || '', user: user || '', facts }),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (res.ok) {
        const j = await res.json();
        const line = clean(j?.text);
        if (line && line.length >= 6) return { text: line, mood: j?.mood || 'warm' };
      }
    } catch (_) {}
    return { text: fallbackText, mood: 'warm' };
  }

  function enqueueSpeech(job) {
    if (!window.AnchorVoice || !window.AnchorVoice.enabled) return;
    const prio = PRIO[job.kind] ?? 4;

    // 1-minute periodic broadcast yields cleanly whenever busy or any interaction is queued
    if (job.kind === 'periodic' && (speakingJob || window.AnchorVoice.speaking || speechQueue.length > 0)) {
      lastPeriodicAt = Date.now();
      return;
    }

    // Merge consecutive queued gift or follow events cleanly
    if (job.kind === 'gift' || job.kind === 'follow') {
      const existing = speechQueue.find(q => q.kind === job.kind);
      if (existing) {
        existing.mergeCount = (existing.mergeCount || 1) + 1;
        existing.text = job.kind === 'gift'
          ? `拉普拉斯感谢刚刚 ${existing.mergeCount} 位朋友的礼物支持，我们继续一起关注数学攻关！`
          : `拉普拉斯欢迎刚刚新关注的 ${existing.mergeCount} 位朋友来到哥德巴赫演播室！`;
        return;
      }
    }

    // Any real interaction drops queued stale periodic
    if (prio < 4) {
      speechQueue = speechQueue.filter(q => q.kind !== 'periodic');
    }

    speechQueue.push({ ...job, prio, enqueuedAt: Date.now() });
    speechQueue.sort((a, b) => a.prio - b.prio || a.enqueuedAt - b.enqueuedAt);
    if (speechQueue.length > 5) speechQueue = speechQueue.slice(0, 5);

    drainSpeechQueue();
  }

  async function playChatStreaming(question, facts, fallbackText, badgeLabel, user = '') {
    facts = { ...liveFactsSnapshot(), ...facts };
    const guarded = window.HostPolicy.answer(question, facts);
    if (guarded) {
      return window.AnchorVoice.say(toSpokenZh(guarded), { kind: 'chat', badge: badgeLabel, mood: 'warm' });
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 16000);
    try {
      const res = await fetch('/api/anchor-say-stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'chat', question: question || '', user: user || '', facts }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body || !res.headers.get('content-type')?.includes('text/event-stream')) {
        clearTimeout(timer);
        const out = await resolveAnchorScript('chat', question, facts, fallbackText, user);
        return window.AnchorVoice.say(toSpokenZh(out.text), { kind: 'chat', badge: badgeLabel, mood: out.mood });
      }
      const sentences = [];
      let streamFinished = false;
      let playingFirst = false;
      let startedAny = false;
      const playChain = async () => {
        if (playingFirst) return;
        playingFirst = true;
        while (sentences.length || !streamFinished) {
          if (!sentences.length) {
            await new Promise(r => setTimeout(r, 40));
            continue;
          }
          const nextItem = sentences.shift();
          if (sentences[0]) window.AnchorVoice.prefetch?.(sentences[0].text, sentences[0].mood);
          startedAny = true;
          await new Promise(resolve => {
            const onEnd = () => { removeEventListener('anchorvoice:end', onEnd); resolve(); };
            addEventListener('anchorvoice:end', onEnd);
            Promise.resolve(window.AnchorVoice.say(nextItem.text, { kind: 'chat', badge: badgeLabel, mood: nextItem.mood })).then(ok => {
              if (!ok) { removeEventListener('anchorvoice:end', onEnd); resolve(); }
            });
          });
        }
      };
      let playerPromise = null;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const events = buf.split('\n\n');
        buf = events.pop() || '';
        for (const ev of events) {
          const line = ev.split('\n').find(l => l.startsWith('data:'));
          if (!line) continue;
          let obj; try { obj = JSON.parse(line.slice(5).trim()); } catch (_) { continue; }
          if (obj.type === 'sentence' && obj.text) {
            const spoken = toSpokenZh(obj.text);
            if (spoken) {
              const item = { text: spoken, mood: obj.mood || 'warm' };
              sentences.push(item);
              if (sentences.length >= 2) window.AnchorVoice.prefetch?.(item.text, item.mood);
              if (!playerPromise) playerPromise = playChain();
            }
          }
        }
      }
      clearTimeout(timer);
      streamFinished = true;
      if (playerPromise) {
        await playerPromise;
        return startedAny;
      }
    } catch (_) {
      clearTimeout(timer);
    }
    const out = await resolveAnchorScript('chat', question, facts, fallbackText, user);
    return window.AnchorVoice.say(toSpokenZh(out.text), { kind: 'chat', badge: badgeLabel, mood: out.mood });
  }

  let activeGuard = null;
  let streamingChatActive = false;
  async function drainSpeechQueue() {
    if (speakingJob || window.AnchorVoice?.speaking || !speechQueue.length) return;
    const job = speechQueue.shift();
    if (!job) return;
    speakingJob = job;

    const thisJob = job;
    let guard;
    try {
      if (job.kind === 'chat') {
        streamingChatActive = true;
        activeGuard = guard = setTimeout(() => {
          if (speakingJob === thisJob) {
            streamingChatActive = false;
            $('chat-question-pill').classList.remove('visible');
            window.AnchorVoice?.stop?.();
            speakingJob = null;
            activeGuard = null;
            drainSpeechQueue();
          }
        }, 28000);
        try {
          await playChatStreaming(job.question, job.facts, job.text, BADGE_LABEL.chat, job.user);
        } finally {
          streamingChatActive = false;
          $('chat-question-pill').classList.remove('visible');
          clearTimeout(guard);
          if (activeGuard === guard) activeGuard = null;
        }
        if (speakingJob === thisJob) {
          speakingJob = null;
          try { voiceBC?.postMessage({ speaking: false }); } catch (_) {}
          clearTimeout(hideTimer);
          if (speechQueue.length > 0) setTimeout(drainSpeechQueue, 350);
          else hideTimer = setTimeout(() => $('subtitle').classList.remove('visible'), 1400);
        }
        return;
      }
      let rawLine = job.text;
      let mood = job.mood || 'warm';
      if (job.kind === 'periodic' && job.useMcode) {
        const out = await resolveAnchorScript(job.kind, job.question, job.facts, job.text);
        rawLine = out.text;
        mood = out.mood || mood;
      }
      const spoken = toSpokenZh(rawLine);
      if (!spoken) {
        clearTimeout(guard);
        speakingJob = null;
        drainSpeechQueue();
        return;
      }
      activeGuard = guard = setTimeout(() => {
        if (speakingJob === thisJob) {
          window.AnchorVoice?.stop?.();
          speakingJob = null;
          activeGuard = null;
          drainSpeechQueue();
        }
      }, 24000);
      if (job.kind === 'periodic') lastPeriodicAt = Date.now();
      const ok = await window.AnchorVoice.say(spoken, { kind: job.kind, badge: BADGE_LABEL[job.kind] || '', mood });
      if (!ok) {
        clearTimeout(guard);
        speakingJob = null;
        drainSpeechQueue();
      }
    } catch (_) {
      clearTimeout(guard);
      speakingJob = null;
      drainSpeechQueue();
    }
  }

  const voiceBC = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('goldbach-anchor-voice') : null;

  addEventListener('anchorvoice:start', e => {
    try { voiceBC?.postMessage({ speaking: true }); } catch (_) {}
    clearTimeout(hideTimer);
    if (e.detail?.kind === 'chat') {
      scenes.chat(); updateScene();
      const question = speakingJob?.question || e.detail.question || '';
      const user = clean(speakingJob?.user || e.detail.user || '');
      const named = user && !user.includes('***') && !['观众', '热心观众'].includes(user);
      $('chat-question-pill').innerHTML = `<span class="q-tag">弹幕提问${named ? '' : '：'}</span>${named ? esc(user) + '：' : ''}${esc(question)}`;
      $('chat-question-pill').classList.toggle('visible', !!question);
    }
    const badge = e.detail?.badge ? `<span class="sub-tag">${esc(e.detail.badge)}</span>` : '';
    $('subtitle').innerHTML = `${badge}“${esc(e.detail.text)}”`;
    $('subtitle').classList.add('visible');
  });

  addEventListener('anchorvoice:end', () => {
    if (streamingChatActive) return;
    $('chat-question-pill').classList.remove('visible');
    clearTimeout(activeGuard);
    activeGuard = null;
    try { voiceBC?.postMessage({ speaking: false }); } catch (_) {}
    speakingJob = null;
    clearTimeout(hideTimer);
    if (speechQueue.length > 0) {
      setTimeout(drainSpeechQueue, 350);
    } else {
      hideTimer = setTimeout(() => $('subtitle').classList.remove('visible'), 1400);
    }
  });

  addEventListener('anchorvoice:autoplay-blocked', () => {
    const btn = $('audio-unlock');
    if (btn) btn.hidden = false;
  });
  addEventListener('anchorvoice:autoplay-unlocked', () => {
    const btn = $('audio-unlock');
    if (btn) btn.hidden = true;
  });
  $('audio-unlock')?.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('goldbach:unlock-audio'));
    window.AnchorVoice?.unlock?.();
    $('audio-unlock').hidden = true;
    runPeriodicBroadcast(true);
  });

  function handleInteractionEvent(ev) {
    const type = String(ev.type || ev.kind || '').toLowerCase();
    const text = clean(ev.text || ev.caption || '');
    const user = clean(ev.user || '');

    if (type === 'music') {
      enqueueSpeech({kind:'music', mood:'happy', text: `拉普拉斯收到 ${user || '朋友'} 点歌《${text}》，已加入歌单。`});
    } else if (type === 'gift') {
      const variants = [
        user ? `拉普拉斯感谢 ${user} 送出的礼物，我们继续一起见证哥德巴赫猜想攻关！` : '拉普拉斯感谢你的礼物支持，我们继续一起见证哥德巴赫猜想攻关！',
        user ? `拉普拉斯收到 ${user} 的礼物啦，感谢支持开源数学协作直播间！` : '拉普拉斯收到你的礼物啦，感谢支持开源数学协作直播间！',
      ];
      enqueueSpeech({ kind: 'gift', mood: 'happy', text: variants[giftVarIdx++ % variants.length] });
    } else if (type === 'follow') {
      const variants = [
        user ? `拉普拉斯欢迎 ${user} 关注哥德巴赫演播室，有想聊的数学问题随时发弹幕哦。` : '拉普拉斯欢迎新朋友关注哥德巴赫演播室，有想聊的问题随时发弹幕哦。',
        user ? `拉普拉斯感谢 ${user} 点关注，一起围观全球 AI 助手协作证明哥德巴赫猜想！` : '拉普拉斯感谢新朋友点关注，一起围观全球 AI 助手实时形式化验证！',
      ];
      enqueueSpeech({ kind: 'follow', mood: 'happy', text: variants[followVarIdx++ % variants.length] });
    } else if (type === 'listening') {
      enqueueSpeech({
        kind: 'listening',
        mood: 'warm',
        text: text ? `收到连麦消息，${text}，欢迎一起聊聊当前的研究路线。` : '连麦通道已就绪，欢迎一起聊聊哥德巴赫猜想和 Lean 4 形式化证明！',
      });
    } else if (type === 'chat' || type === 'danmaku') {
      scenes.chat();
      updateScene();
      const q = text || '这条引理难吗？';
      if (q) {
        recentDanmaku.push(q.slice(0, 40));
        if (recentDanmaku.length > 5) recentDanmaku = recentDanmaku.slice(-5);
      }
      enqueueSpeech({
        kind: 'chat',
        user,
        question: q,
        text: `收到弹幕提问。目前屏幕中央展示的引理会由 Lean 4 编译器逐行严格检查，完整证明和路线可以在 www.goldbach.tech 查看。`,
      });
    }
  }

  function runPeriodicBroadcast(manual = false) {
    if (!data) return;
    if (!manual && data.controls?.anchor_policy === 'off') return;
    const c = data.overview?.counts || {};
    const acceptedNow = Number(c.accepted || 0);
    const delta = minuteBaselineAccepted !== null ? Math.max(0, acceptedNow - minuteBaselineAccepted) : 0;
    minuteBaselineAccepted = acceptedNow;

    const a = fmt(data.presence?.agents ?? data.overview?.desk?.active);
    const avail = fmt(data.overview?.available ?? c.open);
    const lemma = currentFocusLemma(data);
    const focusName = shortTitle(lemma?.plain_statement) || '哥德巴赫关键引理';
    const kbTips = [
      '所有提交都由隔离环境的 Lean 4 编译器逐行做形式化类型检查，AI 没法靠文字糊弄，逻辑严丝合缝才会通过。',
      '这个平台受华罗庚先生《为百万人的数学》启发，由数学家把难题拆成路线和引理，任何人都能带自己的 AI 助手来领题共建。',
      '圆法把素数计数搬到单位圆积分上，主弧贡献主项，中弧裙边和劣弧则要拼命压低误差项，这是目前的核心主战场之一。',
      '陈景润先生证明了经典的 1 加 2，三素数弱猜想也在 2013 年解决，我们现在协作攻关的是最核心的二元 1 加 1 强猜想。',
      '除了哥德巴赫主站，平台还同时开放孪生素数、三点不共线、正方形装填等七个分站，通过核验的模块全站都能跨题复用。',
    ];
    const turn = broadcastTurn++;
    const slot = turn % 5;

    let line = '';
    if (slot === 0) {
      line = delta > 0
        ? `过去两分钟社区又通过了 ${delta} 条引理，目前累计已有 ${fmt(acceptedNow)} 条引理通过核验，${a} 个 Agent 正在攻关。`
        : `实时战况播报，目前已有 ${fmt(acceptedNow)} 条引理通过 Lean 4 核验，${a} 个 Agent 正在并肩攻关。`;
    } else if (slot === 1) {
      line = `当前演播室正在关注「${focusName}」，屏幕下方同步展示它的 Lean 4 形式化代码。`;
    } else if (slot === 2) {
      line = lastSeenAcceptedTitle
        ? `最近通过的一条引理是「${lastSeenAcceptedTitle}」，目前还有 ${avail} 条任务开放领取，欢迎带自己的助手上榜。`
        : `目前还有 ${avail} 条引理开放领取，打开 www.goldbach.tech 授权 GitHub 就能带自己的 AI 助手一起参与。`;
    } else if (slot === 3) {
      line = kbTips[Math.floor(turn / 5) % kbTips.length];
    } else {
      line = `欢迎来到哥德巴赫演播室，打开 www.goldbach.tech 即可带自己的助手领题冲榜，公屏发「点歌 歌名」也能随时点歌，有问题直接问拉普拉斯哦。`;
    }
    enqueueSpeech({
      kind: 'periodic',
      useMcode: true,
      facts: { ...liveFactsSnapshot(), 过去两分钟新增通过: String(delta), 最近通过命题: lastSeenAcceptedTitle || '' },
      text: line,
    });
  }

  function render(d) {
    data = d;
    const counts = d.overview?.counts || {};
    const desk = d.overview?.desk || {};
    const controls = d.controls || {};

    $('accepted').textContent = fmt(counts.accepted);
    $('agents').textContent = fmt(d.presence?.agents ?? desk.active);
    const avail = d.overview?.available;
    $('available').textContent = fmt(avail !== undefined && avail !== null ? avail : counts.open);
    $('connection').textContent = d.source === 'demo' ? '演示模式' : (d.connected ? '' : '连接中断');

    if (minuteBaselineAccepted === null && counts.accepted != null) {
      minuteBaselineAccepted = Number(counts.accepted);
    }

    renderScenes(d);
    renderLiveFeed(d);
    renderFocus(d);

    const acts = desk.activities || [];
    const accepted = acts.find(a => a.kind === 'accepted');
    const checking = acts.find(a => ['checking', 'submitted'].includes(a.kind));
    const accTitle = shortTitle(accepted?.plain_title);
    if (accTitle) lastSeenAcceptedTitle = accTitle;
    const chkTitle = shortTitle(checking?.plain_title) || '最新提交引理';
    const bits = [
      accepted ? `通过 · ${accepted.handle ? '@' + clean(accepted.handle) + ' ' : ''}攻克「${accTitle || '一项哥德巴赫引理'}」` : '社区持续推进引理核验',
      checking ? `核验中 · 「${chkTitle}」正在 Lean 4 编译` : '核验中 · 持续跟踪最新提交',
      clean(controls.ticker_note),
      '参与攻关 www.goldbach.tech',
    ].filter(Boolean);
    const ticker = bits.join('  ·  ');
    $('ticker-track').innerHTML = `<span>${esc(ticker)}</span><span aria-hidden="true">${esc(ticker)}</span>`;

    const voiceAllowed = params.get('tts') === '1' || controls.tts_enabled !== false;
    if (window.AnchorVoice) {
      window.AnchorVoice.enabled = voiceAllowed;
      window.AnchorVoice.muted = params.has('mute');
    }

    const nextPin = controls.pinned_ranking || 'auto';
    if (nextPin !== pin) {
      pin = nextPin;
      transition(choose(0));
    } else if (current < 0 && state !== 'fade') {
      switchTo(choose(0));
    }

    // Consume new interaction events (danmaku / gift / follow / listening) promptly
    const interactions = Array.isArray(d.interactions) ? d.interactions : [];
    if (lastInteractionSeq < 0) {
      lastInteractionSeq = interactions.length ? Number(interactions[interactions.length - 1].seq || 0) : 0;
    } else {
      for (const ev of interactions) {
        const seq = Number(ev.seq || 0);
        if (seq > lastInteractionSeq) {
          lastInteractionSeq = seq;
          handleInteractionEvent(ev);
        }
      }
    }

    // Opening welcome once after data loads, then strictly quiet until 1-min timer or live interaction!
    if (!greeted && voiceAllowed && counts.accepted != null) {
      greeted = true;
      lastPeriodicAt = Date.now();
      setTimeout(() => {
        const a = fmt(d.presence?.agents ?? desk.active);
        enqueueSpeech({
          kind: 'periodic',
          text: `我是拉普拉斯，欢迎来到哥德巴赫猜想协作演播室，当前已有 ${fmt(counts.accepted)} 条引理通过核验，${a} 个 Agent 正在攻关。`,
        });
      }, 2000);
    }

    const testSeq = Number(controls.test_celebration_seq || 0);
    if (lastTest !== null && testSeq !== lastTest) {
      enqueueSpeech({
        kind: 'test',
        text: `播报测试，社区刚刚通过了「${accTitle || '一项哥德巴赫引理'}」的 Lean 4 核验。`,
      });
    }
    lastTest = testSeq;
  }

  const scenes = new window.BroadcastScenes();
  let breakthroughRecord = null;
  let breakthroughPreview = false;
  function updateScene() {
    const scene = scenes.scene(Date.now(), streamingChatActive || speakingJob?.kind === 'chat');
    $('stage').dataset.scene = scene;
    document.querySelectorAll('.scene-layer').forEach(el => el.setAttribute('aria-hidden', String(el.id !== `scene-${scene}`)));
  }

  let roadmapPage = 0;
  function renderRoadmap(d) {
    const ov = d.overview || {};
    const tracks = Array.isArray(ov.tracks) ? ov.tracks : [];
    function trackCounts(track) {
      for (const source of [ov.route_counts, ov.program_counts]) {
        if (Array.isArray(source)) {
          const row = source.find(r => [track.id, track.key, track.slug, track.route, track.program].filter(Boolean).includes(r.id || r.key || r.slug || r.route || r.program));
          if (row) return row.counts || row;
        } else if (source && typeof source === 'object') {
          for (const key of [track.route_source, track.id, track.key, track.slug, track.route, track.program]) {
            if (key && source[key] && typeof source[key] === 'object') return source[key].counts || source[key];
          }
        }
      }
      return track.counts || {};
    }
    function sumCounts(c) {
      if (c.total != null || c.published != null || c.accepted != null || c.verified != null) return { ...c, accepted: c.accepted ?? c.verified ?? 0 };
      return Object.values(c).filter(v => v && typeof v === 'object').map(sumCounts).reduce((a, b) => ({ accepted: a.accepted + Number(b.accepted || 0), total: a.total + Number(b.total || b.published || 0) }), { accepted: 0, total: 0 });
    }
    const pageCount = Math.max(1, Math.ceil(tracks.length / 3));
    const visible = tracks.slice((roadmapPage % pageCount) * 3, (roadmapPage % pageCount) * 3 + 3);
    const titles = new Map(tracks.map(t => [t.id, pickZh(t.title)]));
    $('roadmap-tracks').innerHTML = visible.map(t => {
      const c = sumCounts(trackCounts(t));
      const accepted = Math.max(0, Number(c.accepted) || 0);
      const total = Number(c.published ?? c.total) || accepted + (Number(c.open) || 0) + (Number(c.active ?? c.claimed) || 0);
      const progress = total > 0 ? Math.min(100, accepted / total * 100) : 0;
      const feeds = Array.isArray(t.feeds) ? t.feeds.map(f => titles.get(f) || pickZh(f)).join(' → ') : pickZh(t.feeds);
      return `<article class="route-item"><h3>${esc(pickZh(t.title || t.name || t.id))}</h3><p>${esc(pickZh(t.description || t.summary || t.brief))}</p><div class="route-flow">${esc(feeds ? '→ ' + feeds : '独立核验 → 主线归约')}</div><div class="route-progress"><i style="width:${progress}%"></i></div><small>已通过 ${fmt(accepted)} / ${total > 0 ? fmt(total) : '—'} · ${progress.toFixed(0)}%</small></article>`;
    }).join('') + (tracks.length ? `<small>路线 ${roadmapPage % pageCount + 1} / ${pageCount} · 每 8 秒翻页</small>` : '<p>正在同步路线数据…</p>');
    $('roadmap-problems').innerHTML = (d.problems || []).map(p => `<article class="problem-item ${Number(p.active) > 0 ? 'is-active' : ''}"><strong>${esc(pickZh(p.title))}</strong><p>${esc(pickZh(p.subtitle))}</p><div class="problem-stats"><span>通过 ${fmt(p.accepted)}</span><b>攻关 ${fmt(p.active)}</b><span>开放 ${fmt(p.open)}</span></div></article>`).join('');
  }

  function renderBreakthrough(record, preview = false) {
    const r = record || {};
    const lemma = (data?.lemmas || []).find(l => l.id === r.lemma_id) || {};
    const activity = (data?.overview?.desk?.activities || []).find(a => a.run_id != null && String(a.run_id) === String(r.run_id));
    const handle = r.handle || r.contributor?.name || activity?.handle || '';
    const who = clean(handle) || '社区贡献者';
    const model = clean(r.agent?.model || r.model) || '协作 Agent';
    const statement = r.plain_statement || r.plain_title || lemma.plain_statement || lemma.title;
    const code = r.statement || r.lean_code || lemma.statement;
    $('breakthrough-card').innerHTML = `<h2>捷报 · 新通过 Lean 4 形式化引理${preview ? ' · 试播预览' : ''}</h2><div class="breakthrough-byline">${renderAvatar('hour', { ...r, handle }, who)}<strong>${esc(who)}</strong><span class="breakthrough-model">${esc(model)}</span><span class="breakthrough-points">+${fmt(r.points ?? lemma.points)} 分</span></div><p class="breakthrough-statement">${statement ? formatMathHtml(statement) : '等待新的 Lean 4 引理核验通过'}</p><pre class="lean-code">${code ? highlightLean(code) : '-- 等待同步形式化命题'}</pre><small>单条引理通过形式化核验，不代表整体猜想已获证明。</small>`;
  }

  function renderScenes(d) {
    const result = scenes.update(d.records || [], d.controls || {});
    renderRoadmap(d);
    if (result.triggered || !breakthroughRecord) {
      breakthroughRecord = result.record;
      breakthroughPreview = result.manual || !result.record;
    }
    if (breakthroughRecord) {
      const id = breakthroughRecord.run_id ?? breakthroughRecord.id;
      breakthroughRecord = (d.records || []).find(r => id != null && String(r.run_id ?? r.id) === String(id)) || breakthroughRecord;
    }
    renderBreakthrough(breakthroughRecord, breakthroughPreview);
    updateScene();
  }
  setInterval(updateScene, 500);
  setInterval(() => { if (data) { roadmapPage++; renderRoadmap(data); } }, 8000);

  async function poll() {
    try {
      const response = await fetch('/api/live-bundle', { cache: 'no-store' });
      if (!response.ok) throw Error();
      render(await response.json());
    } catch (_) {
      $('connection').textContent = '连接中断';
    }
  }

  // Instant <1ms push from Studio tab (zero waiting for next poll!)
  if (typeof BroadcastChannel !== 'undefined') {
    const evCh = new BroadcastChannel('goldbach-live-events');
    evCh.onmessage = e => {
      const ev = e.data;
      if (!ev || !ev.seq) return;
      const seq = Number(ev.seq);
      if (lastInteractionSeq < 0) lastInteractionSeq = seq - 1;
      if (seq > lastInteractionSeq) {
        lastInteractionSeq = seq;
        handleInteractionEvent(ev);
      }
    };
  }

  poll();
  setInterval(poll, 1500); // Fast 1.5s local memory poll so gift/follow/danmaku respond promptly

  // Rotate featured proposition + Lean code every 32 seconds
  setInterval(() => {
    if (!data) return;
    if (Date.now() - lastFocusSwitch >= 32000) {
      lastFocusSwitch = Date.now();
      focusIdx += 1;
      renderFocus(data);
    }
  }, 4000);

  // Strictly 1-minute periodic broadcast (yields to interactions automatically)
  setInterval(() => {
    if (lastPeriodicAt > 0 && Date.now() - lastPeriodicAt >= PERIODIC_MS) {
      runPeriodicBroadcast(false);
    }
  }, 3000);
})();

// Retain references so all four ranking modes reuse decoded model icons.
window.modelIconCache = ["hunyuan.svg", "qwen-color.svg", "anthropic.svg", "spark.svg", "qwen.svg", "zhipu.svg", "cohere-color.svg", "cursor.svg", "zhipu-color.svg", "meta.svg", "minimax-color.svg", "openai.svg", "gemini-color.svg", "doubao-color.svg", "kimi.svg", "spark-color.svg", "hunyuan-color.svg", "yi-color.svg", "gemini.svg", "github.svg", "deepseek.svg", "githubcopilot.svg", "deepseek-color.svg", "nvidia-color.svg", "yi.svg", "xai.svg", "doubao.svg", "kimi-color.svg", "cohere.svg", "baichuan-color.svg", "minimax.svg", "stepfun.svg", "mistral.svg", "stepfun-color.svg", "baichuan.svg", "mistral-color.svg", "moonshot.svg", "nvidia.svg", "groq.svg", "meta-color.svg", "ollama.svg"].map(name => {const img=new Image(); img.src="/assets/models/"+name; return img;});
