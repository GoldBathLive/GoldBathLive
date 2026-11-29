/* ============================================================
   AI 主播 · Live2D 运行时（Cubism 4/5 模型）
   ------------------------------------------------------------
   放入模型：把 Cubism Editor 导出的整套文件放到
       assets/anchor/live2d/anchor.model3.json   （入口）
       assets/anchor/live2d/<贴图目录>/…          （由 model3.json 引用）
   调试可用 URL 参数临时指定：?live2d=/assets/anchor/live2d/xxx.model3.json

   优先级：Live2D 模型 → 分层部件（anchor-parts.js）→ 2.5D 立绘。
   任何一档失败都回退到下一档，不影响开播。

   运行时（本地化，OBS 离线可跑）：
       runtime/live2dcubismcore.min.js                Live2D 官方 SDK（专有许可，见同目录 LICENSE）
       runtime/pixi.min.js                            pixi.js 7（MIT）
       runtime/pixi-live2d-display.cubism4.min.js     pixi-live2d-display 0.4（MIT）
   ============================================================ */

(() => {
  'use strict';

  const RUNTIME = '/assets/anchor/live2d/runtime/';
  const DEFAULT_MODEL = '/assets/anchor/live2d/anchor.model3.json';
  const PARAMS = new URLSearchParams(window.location.search);
  const MODEL_URL = PARAMS.get('live2d') || DEFAULT_MODEL;

  let app = null;
  let model = null;
  let stageEl = null;
  let canvas = null;
  let ready = false;
  let baseScale = 1;
  let hop = null;

  const t0 = performance.now();
  let cheerUntil = 0;
  let thinkUntil = 0;
  let nextBlink = 1.6;
  let blinkUntil = 0;
  let idleGroup = null;
  let nextIdle = 6;
  let idleByParams = false;

  const now = () => (performance.now() - t0) / 1000;
  const core = () => model?.internalModel?.coreModel;
  const hasParam = (id) => { try { return core().getParameterIndex(id) >= 0; } catch (_) { return false; } };
  const setParam = (id, v) => { try { core().setParameterValueById(id, v); } catch (_) {} };
  const groups = () => model?.internalModel?.motionManager?.groups || {};

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error(`加载失败: ${src}`));
      document.head.appendChild(s);
    });
  }

  // 用 GET 探测：本地服务未实现 HEAD，HEAD 会返回 501
  async function exists(url) {
    try { return (await fetch(url, { cache: 'no-store' })).ok; }
    catch (_) { return false; }
  }

  /* 只看响应头就放弃正文：用于探测大贴图是否存在，避免整张下载 */
  async function existsLight(url) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (res.body) { try { await res.body.cancel(); } catch (_) {} }
      return res.ok;
    } catch (_) { return false; }
  }

  /* 预检：入口引用的贴图是否齐全（素材分批到位时避免半截渲染） */
  async function texturesReady() {
    try {
      const meta = await (await fetch(MODEL_URL, { cache: 'no-store' })).json();
      const refs = (meta && meta.FileReferences && meta.FileReferences.Textures) || [];
      const base = MODEL_URL.slice(0, MODEL_URL.lastIndexOf('/') + 1);
      for (const t of refs) {
        if (!(await existsLight(base + t))) {
          console.warn(`[anchor] Live2D 贴图缺失：${t}，保持回退`);
          return false;
        }
      }
      return true;
    } catch (_) { return true; } // 读不到入口内容就交给加载器自己报错
  }

  /* 按实际绘制范围等比适配：底边贴地、水平居中，顶部给气泡留位 */
  function fit() {
    if (!app || !model || !stageEl) return;
    const w = stageEl.clientWidth;
    const h = stageEl.clientHeight;
    if (!w || !h) return;
    app.renderer.resize(w, h);

    let bx = 0, by = 0, bw = 0, bh = 0;
    try {
      const b = model.getLocalBounds();
      bx = b.x; by = b.y; bw = b.width; bh = b.height;
    } catch (_) {}
    if (!bw || !bh) {
      const im = model.internalModel || {};
      bw = im.originalWidth || im.width || 1;
      bh = im.originalHeight || im.height || 1;
    }

    const bubble = document.getElementById('anchor-bubble');
    const topInset = bubble ? bubble.offsetHeight + 28 : 0;
    const avail = Math.max(120, h - topInset);

    baseScale = Math.min(w / bw, avail / bh) * 0.96;
    model.anchor.set(0, 0);
    model.scale.set(baseScale);
    model.position.set(w / 2 - (bx + bw / 2) * baseScale, h - 8 - (by + bh) * baseScale);
  }

  /* 欢呼：模型自带动作 → 表情 → 程序化跳一下（三者叠加） */
  function cheer() {
    if (!ready) return;
    cheerUntil = now() + 1.2;
    const g = groups();
    for (const name of ['Cheer', 'cheer', 'Joy', 'joy', 'Special', 'Tap', 'tap', 'Happy', 'happy']) {
      if (g[name]) { try { model.motion(name, 2); } catch (_) {} break; }
    }
    try { model.expression('happy'); } catch (_) {}
    startHop();
  }

  /* 思考：提交被驳回时的反应 */
  function think() {
    if (!ready) return;
    thinkUntil = now() + 2.6;
  }

  function startHop() {
    if (hop) cancelAnimationFrame(hop);
    const start = performance.now();
    const step = (ts) => {
      const p = Math.min(1, (ts - start) / 700);
      const lift = Math.sin(p * Math.PI);
      model.scale.set(baseScale * (1 + 0.03 * lift));
      model.rotation = 0.035 * Math.sin(p * Math.PI * 2);
      if (p < 1) hop = requestAnimationFrame(step);
      else { model.scale.set(baseScale); model.rotation = 0; hop = null; }
    };
    hop = requestAnimationFrame(step);
  }

  /* 每帧驱动：眨眼、口型（跟随真实音量）、待机参数 */
  function drive() {
    if (!ready) return;
    const t = now();
    const cheering = t < cheerUntil;
    const thinking = t < thinkUntil;

    // 眨眼
    if (hasParam('ParamEyeLOpen')) {
      if (t > nextBlink) { blinkUntil = t + 0.12; nextBlink = t + 2.6 + Math.random() * 3.2; }
      const open = cheering ? 1 : (thinking ? 0.55 : (t < blinkUntil ? 0 : 1));
      setParam('ParamEyeLOpen', open);
      setParam('ParamEyeROpen', open);
    }

    // 口型：优先用 edge-tts 的真实音量，其次浏览器语音时用正弦近似
    const av = window.AnchorVoice;
    const byEdge = Boolean(av?.speaking);
    const byBrowser = Boolean(window.speechSynthesis && window.speechSynthesis.speaking);
    if (hasParam('ParamMouthOpenY')) {
      const open = cheering ? 0.9
        : byEdge ? Math.min(1, 0.12 + ((av.level || 0) > 0.02 ? av.level * 1.6
          : 0.35 + 0.35 * Math.abs(Math.sin(t * 9))))
          : byBrowser ? 0.35 + 0.35 * Math.abs(Math.sin(t * 9))
            : 0;
      setParam('ParamMouthOpenY', open);
    }

    // 思考：歪头
    if (thinking && hasParam('ParamAngleZ')) setParam('ParamAngleZ', 12);

    // 没有待机动作组时，用参数自己驱动呼吸与转头
    if (idleByParams) {
      if (hasParam('ParamAngleX')) setParam('ParamAngleX', 8 * Math.sin(t * 0.7));
      if (hasParam('ParamAngleY')) setParam('ParamAngleY', 5 * Math.sin(t * 0.5));
      if (hasParam('ParamAngleZ')) setParam('ParamAngleZ', 6 * Math.sin(t * 0.9));
      if (hasParam('ParamBodyAngleX')) setParam('ParamBodyAngleX', 3 * Math.sin(t * 0.6));
      if (hasParam('ParamBreath')) setParam('ParamBreath', 0.5 + 0.5 * Math.sin(t * 1.6));
    } else if (idleGroup && t > nextIdle && !cheering) {
      // 待机动作循环：播完过一会儿再起一个
      nextIdle = t + 9 + Math.random() * 5;
      try { model.motion(idleGroup, 1); } catch (_) {}
    }
  }

  async function init() {
    stageEl = document.querySelector('.anchor-stage');
    canvas = document.getElementById('anchor-canvas');
    if (!stageEl || !canvas) return;
    if (window.AnchorV4?.active) return;       // AI 主播（V4）优先
    if (!(await exists(MODEL_URL))) return; // 没有模型 → 交给分层部件 / 立绘
    if (!(await texturesReady())) return;   // 贴图不全 → 同样回退，避免半截渲染

    try {
      await loadScript(RUNTIME + 'live2dcubismcore.min.js');
      await loadScript(RUNTIME + 'pixi.min.js');
      await loadScript(RUNTIME + 'pixi-live2d-display.cubism4.min.js');

      app = new PIXI.Application({
        view: canvas,
        width: stageEl.clientWidth,
        height: stageEl.clientHeight,
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: 1,
      });

      model = await PIXI.live2d.Live2DModel.from(MODEL_URL);
      model.autoInteract = false; // 不用鼠标跟随，待机由我们自己驱动
      app.stage.addChild(model);
      fit();
      // 首帧前绘制范围可能还没就绪，等渲染器跑过几帧再校正
      let ticks = 0;
      const settle = () => { if (++ticks <= 3) { fit(); app.ticker.addOnce(settle); } };
      app.ticker.addOnce(settle);
      new ResizeObserver(fit).observe(stageEl);

      const g = groups();
      idleGroup = ['Idle', 'idle', '通常', 'Wait', 'wait'].find((k) => g[k]) || null;
      idleByParams = !idleGroup;
      if (idleGroup) { try { model.motion(idleGroup, 1); } catch (_) {} }

      if (window.AnchorV4?.active) { // 加载期间 V4 已接管，让位
        try { app.destroy(true); } catch (_) {}
        app = null; model = null;
        return;
      }
      ready = true;
      app.ticker.add(drive, null, PIXI.UPDATE_PRIORITY.LOW); // 在模型自身更新之后覆盖参数

      if (window.AnchorParts?.active) window.AnchorParts.disable();
      canvas.classList.add('on');
      const fig = document.getElementById('anchor-figure');
      if (fig) fig.style.display = 'none';
      const floor = document.querySelector('.anchor-floor');
      if (floor) floor.style.display = 'none';
      const sub = document.querySelector('.anchor-card .card-sub');
      if (sub) sub.textContent = '实时播报 · Live2D';
    } catch (err) {
      console.warn('[anchor] Live2D 加载失败，回退：', err);
      ready = false;
      model = null;
      if (app) { try { app.destroy(true); } catch (_) {} app = null; }
      // 回退：优先分层部件，其次立绘
      if (window.AnchorParts) window.AnchorParts.init();
      else {
        const fig = document.getElementById('anchor-figure');
        if (fig) fig.style.display = '';
      }
    }
  }

  window.AnchorLive2D = {
    init,
    cheer,
    think,
    get active() { return ready; },
    info() {
      if (!ready) return { active: false, model: MODEL_URL };
      const g = groups();
      let params = [];
      try {
        const c = core();
        params = (c._parameterIds || []).map((p) => (typeof p === 'string' ? p : p?.id)).filter(Boolean);
      } catch (_) {}
      return { active: true, model: MODEL_URL, idleGroup, idleByParams, groups: Object.keys(g), params };
    },
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
