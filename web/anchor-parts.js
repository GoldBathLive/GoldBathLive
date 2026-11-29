/* ============================================================
   AI 主播 · 分层部件渲染（MiniMax 正面立绘分层原画 v1）
   ------------------------------------------------------------
   部件来自官方分层素材包：assets/anchor/live2d/parts/*.png + manifest.json
   （58 层：头部 26 层含眼/嘴替换，身体、手臂、道具；画布逻辑尺寸 580×1024）

   变换逻辑移植自素材包自带的 Preview.html（头部转动、眨眼、口型、视线、
   耳环/工牌摆动），并接上直播事件：
     · 待机      呼吸式歪头 + 眨眼 + 视线游移
     · 说话      跟随浏览器 TTS 张合嘴
     · 欢呼      有新引理通过时跳一下 + 张嘴大笑
   调试：?props=Recorder,Windscreen,Shell 可显示默认关闭的道具层
   ============================================================ */

(() => {
  'use strict';

  const BASE = '/assets/anchor/live2d/parts/';
  const W = 580;
  const H = 1024;
  const params = new URLSearchParams(window.location.search);
  const EXTRA_PROPS = new Set((params.get('props') || '').split(',').filter(Boolean));

  let items = [];
  const byId = new Map();
  let cv = null;
  let ctx = null;
  let stageEl = null;
  let ready = false;
  const t0 = performance.now();
  let cheerUntil = 0;
  let thinkUntil = 0;

  const around = (x, y, a) => { ctx.translate(x, y); ctx.rotate(a); ctx.translate(-x, -y); };
  const draw = (l) => { if (l && l.im) ctx.drawImage(l.im, l.x, l.y, l.w, l.h); };

  // 用 GET 探测：本地服务未实现 HEAD，HEAD 会返回 501
  async function exists(url) {
    try { return (await fetch(url, { cache: 'no-store' })).ok; }
    catch (_) { return false; }
  }

  function loadImage(l) {
    return new Promise((ok, fail) => {
      l.im = new Image();
      l.im.onload = ok;
      l.im.onerror = () => fail(new Error(`部件加载失败: ${l.id}`));
      l.im.src = `${BASE}${l.id}.png`;
    });
  }

  function state(now) {
    const t = (now - t0) / 1000;
    // 官方预览的待机曲线：眨眼 + 歪头 + 视线
    const phase = (t + 0.3) % 3.35;
    let eye = 1 - Math.pow(Math.max(0, 1 - Math.abs(phase - 0.4) / 0.14), 1.25);
    let head = 2.6 * Math.sin(t);
    const look = 0.7 * Math.sin(t * 1.45);

    // 嘴：待机基本闭合；TTS 说话时张合；欢呼时大笑
    let mouth = 0.1 + 0.04 * Math.sin(t * 1.7);
    const av = window.AnchorVoice;
    if (av?.speaking) {
      const lvl = av.level || 0;
      // edge-tts：真实音量；分析器取不到数据（无音频设备等）时回落到正弦
      mouth = Math.min(1, 0.12 + (lvl > 0.02 ? lvl * 1.6 : 0.35 + 0.35 * Math.abs(Math.sin(t * 9))));
    } else if (window.speechSynthesis && window.speechSynthesis.speaking) {
      mouth = 0.3 + 0.6 * Math.abs(Math.sin(t * 9)); // 浏览器语音：正弦近似
    }
    const cheering = t < cheerUntil;
    if (cheering) { mouth = 1; eye = 1; head += 2.5 * Math.sin((cheerUntil - t) * 6); }

    // 思考（提交被驳回时）：歪头、眯眼、看向一侧
    const thinking = t < thinkUntil;
    if (thinking) { eye = Math.min(eye, 0.55); look = -0.85; head += 2.2; mouth = 0.22; }

    return { eye, mouth, head, look, t, cheering };
  }

  function render(now) {
    if (!ready) return;
    const p = state(now);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);

    // 底边贴地、水平居中；欢呼时整体上跳；顶部给气泡留出空间
    const bubble = document.getElementById('anchor-bubble');
    const topInset = bubble ? bubble.offsetHeight + 28 : 0;
    const avail = Math.max(120, cv.height - topInset);
    const s = Math.min(cv.width / W, avail / H) * 0.98;
    const hop = p.cheering ? Math.sin((1 - (cheerUntil - p.t) / 1.2) * Math.PI) * 16 : 0;
    ctx.translate((cv.width - s * W) / 2, cv.height - s * H - hop * s);
    ctx.scale(s, s);

    // 脚下阴影（不随身体摆动）
    const sg = ctx.createRadialGradient(320, 1004, 6, 320, 1004, 150);
    sg.addColorStop(0, 'rgba(120,80,30,0.24)');
    sg.addColorStop(1, 'rgba(120,80,30,0)');
    ctx.save();
    ctx.translate(320, 1004); ctx.scale(1, 0.16); ctx.translate(-320, -1004);
    ctx.fillStyle = sg;
    ctx.beginPath(); ctx.arc(320, 1004, 150, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    // 整体待机：呼吸（绕脚底纵向微缩放）+ 重心微摆
    const breath = 1 + 0.006 * Math.sin(p.t * 1.9);
    const sway = (0.35 * Math.sin(p.t * 0.8) * Math.PI) / 180;
    ctx.translate(320, 1000); ctx.rotate(sway); ctx.scale(1, breath); ctx.translate(-320, -1000);

    const head = (p.head * Math.PI) / 180;
    const moveHead = () => around(320, 190, head);
    const eyeScale = 0.11 + 0.89 * p.eye;
    const mouthScale = 0.1 + 0.9 * p.mouth;

    for (const l of items) {
      const id = l.id;
      if (l.hidden && !EXTRA_PROPS.has(id)) continue;

      ctx.save();
      if (l.group === 'head') moveHead();

      if (/^(EyeWhite|Iris|Catchlight|Lash)_/.test(id)) {
        ctx.translate(0, 128); ctx.scale(1, eyeScale); ctx.translate(0, -128);
        ctx.globalAlpha = Math.min(1, p.eye / 0.24);
        if (/^(Iris|Catchlight)_/.test(id) && p.look) {
          const right = id.endsWith('_R');
          ctx.beginPath();
          ctx.ellipse(right ? 296 : 349, 124, right ? 13.5 : 13, 9, 0, 0, Math.PI * 2);
          ctx.clip();
          ctx.translate(p.look * 1.6, 0);
        }
      }

      if (/^(UpperLip|LowerLip|Tongue|MouthCavity)$/.test(id)) {
        ctx.translate(0, 151); ctx.scale(1, mouthScale); ctx.translate(0, -151);
        ctx.globalAlpha = Math.min(1, p.mouth / 0.23);
      }

      // 发丝摆动：发梢相位滞后于头部
      if (/^(HairSide|Fringe)/.test(id)) around(320, 78, 0.018 * Math.sin(p.t * 1.25 + (id.endsWith('_L') ? 0.5 : 0)));
      if (id === 'HairBack') around(320, 110, 0.012 * Math.sin(p.t * 1.25 - 0.4));
      if (id.startsWith('Earring')) around(id.endsWith('_R') ? 280 : 362, 155, 0.037 * Math.sin(p.t * 2.4));
      if (id === 'IDBadge') around(320, 294, 0.022 * Math.sin(p.t * 2.4 + 0.6));

      draw(l);
      ctx.restore();

      // 闭眼 / 闭口替换层
      if (id === 'Lash_L' && p.eye < 0.25) {
        ctx.save(); moveHead(); ctx.globalAlpha = 1 - p.eye / 0.25;
        draw(byId.get('Blink_R')); draw(byId.get('Blink_L'));
        ctx.restore();
      }
      if (id === 'LowerLip' && p.mouth < 0.26) {
        ctx.save(); moveHead(); ctx.globalAlpha = 1 - p.mouth / 0.26;
        draw(byId.get('MouthClosed'));
        ctx.restore();
      }
    }

    requestAnimationFrame(render);
  }

  function resize() {
    if (!cv || !stageEl) return;
    const w = stageEl.clientWidth;
    const h = stageEl.clientHeight;
    if (!w || !h) return;
    cv.width = w;
    cv.height = h;
  }

  function cheer() {
    if (!ready) return;
    cheerUntil = (performance.now() - t0) / 1000 + 1.2;
  }

  /* 思考：提交被驳回时的反应 */
  function think() {
    if (!ready) return;
    thinkUntil = (performance.now() - t0) / 1000 + 2.6;
  }

  async function init() {
    stageEl = document.querySelector('.anchor-stage');
    cv = document.getElementById('anchor-parts');
    if (!stageEl || !cv) return;
    if (window.AnchorV4?.active) return;                    // AI 主播（V4）优先
    if (!(await exists(`${BASE}manifest.json`))) return; // 没有部件 → 保持立绘 / Live2D

    try {
      ctx = cv.getContext('2d');
      const manifest = await (await fetch(`${BASE}manifest.json`, { cache: 'no-store' })).json();
      items = manifest;
      items.forEach((l) => byId.set(l.id, l));
      await Promise.all(items.map(loadImage));

      if (window.AnchorV4?.active) return; // 加载期间 V4 已接管，让位
      ready = true;
      resize();
      new ResizeObserver(resize).observe(stageEl);

      cv.classList.add('on');
      const fig = document.getElementById('anchor-figure');
      if (fig) fig.style.display = 'none';
      const floor = document.querySelector('.anchor-floor');
      if (floor) floor.style.display = 'none';

      requestAnimationFrame(render);
    } catch (err) {
      console.warn('[anchor] 分层部件加载失败，回退到立绘：', err);
      ready = false;
    }
  }

  function disable() {
    ready = false;
    if (cv) cv.classList.remove('on');
  }

  // debugRender：调试用，手动渲染指定时刻的一帧（无头环境下 rAF 会被节流，用它验证动画）
  window.AnchorParts = { init, cheer, think, disable, debugRender: render, get active() { return ready; } };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
