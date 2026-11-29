/* ============================================================
   AI 主播 · V4 素材包运行时接入
   ------------------------------------------------------------
   素材包自带一套完整的直播服务（anchor-v4/live_server.py）：
     · 透明画面页  /obs      → serve.py 代理为 /anchor/obs
     · 状态         /api/state → 代理为 /api/state
     · 事件         /api/event → 代理为 /api/event
   本模块负责：探测服务是否可用 → 把右栏换成它的透明画面 →
   把直播间的数据事件翻译成它的动作与字幕，并在朗读时推送开口量。

   事件类型（素材包定义）：
     chat 读弹幕 / thinking 思考 / listening 倾听 / follow 关注 /
     gift 比心致谢 / away 暂离 / closing 下播 / idle 候场
   语音：answer.start → answer.level(0–1, 约 20 次/秒) → answer.end，同一 turn 关联。

   服务没起时不做任何事，页面回落到分层部件或 2.5D 立绘。
   ============================================================ */

(() => {
  'use strict';

  let active = false;
  let frame = null;
  let stageEl = null;
  let session = null;

  const speakingNow = () => Boolean(window.AnchorVoice?.speaking)
    || Boolean(window.speechSynthesis && window.speechSynthesis.speaking);

  async function probe() {
    try { return (await fetch('/api/state', { cache: 'no-store' })).ok; }
    catch (_) { return false; }
  }

  function post(type, extra) {
    return fetch('/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, ...(extra || {}) }),
    }).then((r) => r.ok).catch(() => false);
  }

  /* 朗读一段：等语音真正开始后推 answer.start，播放期间按音量推 level，结束后推 end */
  function startAnswer(text) {
    stopAnswer();
    const turn = `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const s = { turn, started: false, wait: null, tick: null, kill: null };
    session = s;

    s.kill = setTimeout(() => stopAnswer(), 15000); // 兜底：最长 15 秒

    s.wait = setInterval(() => {
      if (session !== s) { clearInterval(s.wait); return; }
      if (!speakingNow()) return;
      clearInterval(s.wait);
      s.started = true;
      post('answer.start', { turn, caption: text });
      const t0 = performance.now();
      s.tick = setInterval(() => {
        if (session !== s) { clearInterval(s.tick); return; }
        if (!speakingNow()) { stopAnswer(); return; }
        let lvl = window.AnchorVoice?.speaking ? (window.AnchorVoice.level || 0) : 0;
        if (lvl < 0.02) { // 分析器取不到数据时用正弦近似，保证嘴在动
          const t = (performance.now() - t0) / 1000;
          lvl = 0.35 + 0.35 * Math.abs(Math.sin(t * 9));
        }
        post('answer.level', { turn, level: Math.min(1, lvl) });
      }, 50);
    }, 60);
  }

  function stopAnswer() {
    const s = session;
    session = null;
    if (!s) return;
    clearInterval(s.wait); clearInterval(s.tick); clearTimeout(s.kill);
    if (s.started) post('answer.end', { turn: s.turn });
  }

  /* 播报一句话：动作类型 + 字幕；speak 为真时同步语音并驱动口型 */
  function say(text, { type = 'chat', speak = false } = {}) {
    if (!active) return false;
    post(type, { caption: text });
    if (speak) startAnswer(text);
    return true;
  }

  function event(type, caption) {
    if (!active) return false;
    post(type, caption ? { caption } : undefined);
    return true;
  }

  async function init() {
    stageEl = document.querySelector('.anchor-stage');
    if (!stageEl) return;
    if (!(await probe())) return; // 服务没起 → 交给分层部件 / 立绘

    frame = document.createElement('iframe');
    frame.className = 'anchor-v4-frame';
    frame.src = '/anchor/obs?overlay=1';
    frame.title = 'AI 主播';
    stageEl.appendChild(frame);
    active = true;


    if (window.AnchorParts?.active) window.AnchorParts.disable();
    for (const id of ['anchor-parts', 'anchor-canvas']) {
      const el = document.getElementById(id);
      if (el) el.classList.remove('on');
    }
    const fig = document.getElementById('anchor-figure');
    if (fig) fig.style.display = 'none';
    const floor = document.querySelector('.anchor-floor');
    if (floor) floor.style.display = 'none';
    const bubble = document.getElementById('anchor-bubble');
    if (bubble) bubble.style.display = 'none'; // 字幕由主播页自己显示
    const sub = document.querySelector('.anchor-card .card-sub');
    if (sub) sub.textContent = '实时播报 · AI 主播';
  }

  window.AnchorV4 = {
    init,
    say,
    event,
    stopAnswer,
    get active() { return active; },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
