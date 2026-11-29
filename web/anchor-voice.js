/* ============================================================
   AI 主播 · 语音播报
   ------------------------------------------------------------
   优先走本机 edge-tts 服务（serve.py 代理 /api/tts → tts/server.mjs），
   失败或服务未启动时回落到浏览器内置语音（speechSynthesis）。
   是否启用由页面控制：?tts=1 或导播台「中文语音播报」开关。
   ============================================================ */

(() => {
  'use strict';

  const state = {
    enabled: false,
    voice: 'zh-CN-XiaoxiaoNeural',
    rate: '+0%',
    speaking: false,
  };
  let current = null;
  let actx = null;
  let analyser = null;
  let source = null;
  let buf = null;

  /* 把音频接到分析器上，既能取真实音量做口型，又不影响播放 */
  function attach(audio) {
    try {
      if (!actx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        actx = new Ctx();
        analyser = actx.createAnalyser();
        analyser.fftSize = 512;
        analyser.connect(actx.destination);
        buf = new Uint8Array(analyser.frequencyBinCount);
      }
      if (actx.state === 'suspended') actx.resume();
      if (source) { try { source.disconnect(); } catch (_) {} }
      source = actx.createMediaElementSource(audio);
      source.connect(analyser);
    } catch (_) {}
  }

  function level() {
    if (!analyser || !state.speaking) return 0;
    try {
      analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) { const d = (buf[i] - 128) / 128; sum += d * d; }
      return Math.min(1, Math.sqrt(sum / buf.length) * 4);
    } catch (_) { return 0; }
  }

  function browserFallback(text) {
    try {
      if (!('speechSynthesis' in window)) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'zh-CN';
      u.rate = 1.05;
      window.speechSynthesis.speak(u);
    } catch (_) {}
  }

  function stop() {
    if (current) { try { current.pause(); } catch (_) {} current = null; }
    state.speaking = false;
    try { window.speechSynthesis.cancel(); } catch (_) {}
  }

  /* 返回 true 表示已交给 edge-tts 播放；false 表示回落到浏览器语音 */
  async function say(text) {
    if (!state.enabled || !text) return false;
    stop();
    try {
      const res = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice: state.voice, rate: state.rate }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      if (!blob.size) throw new Error('空音频');

      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      current = audio;
      attach(audio);
      audio.onplaying = () => { state.speaking = true; };
      const done = () => {
        state.speaking = false;
        if (current === audio) current = null;
        URL.revokeObjectURL(url);
      };
      audio.onended = done;
      audio.onerror = done;
      await audio.play();
      return true;
    } catch (_) {
      browserFallback(text);
      return false;
    }
  }

  window.AnchorVoice = {
    say,
    stop,
    configure(patch) { Object.assign(state, patch || {}); },
    get speaking() { return state.speaking; },
    get level() { return level(); },
    get enabled() { return state.enabled; },
    set enabled(v) { state.enabled = Boolean(v); if (!v) stop(); },
  };
})();
