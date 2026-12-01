/* Buffered TTS playback with native fallback and RMS lip-sync. */
(() => {
  'use strict';

  const state = {
    enabled: true,
    muted: false,
    voice: 'zh-CN-XiaoxiaoNeural',
    rate: '+2%',
    speaking: false,
    simulatedLevel: 0,
    smoothedRms: 0,
    autoplayBlocked: false,
  };

  let current = null;
  let context = null;
  let analyser = null;
  let buffer = null;
  let generation = 0;
  let blobURL = null;
  let requestController = null;
  let usingAnalyser = false;
  let simTimer = null;
  let simEndTimer = null;
  let hardWatchdog = null;

  const emit = (type, detail = {}) =>
    window.dispatchEvent(new CustomEvent(`anchorvoice:${type}`, { detail }));

  function clearTimers() {
    clearInterval(simTimer);
    clearTimeout(simEndTimer);
    clearTimeout(hardWatchdog);
    simTimer = null;
    simEndTimer = null;
    hardWatchdog = null;
    state.simulatedLevel = 0;
  }

  function finish(token) {
    if (token !== generation) return;
    generation++;
    clearTimers();
    state.speaking = false;
    state.smoothedRms = 0;
    releaseAudio();
    emit('end');
  }

  function stop() {
    generation++;
    clearTimers();
    state.smoothedRms = 0;
    requestController?.abort();
    requestController = null;
    releaseAudio();
    if (state.speaking) {
      state.speaking = false;
      emit('end');
    }
  }

  function startSimEnvelope(token) {
    clearInterval(simTimer);
    const t0 = performance.now();
    simTimer = setInterval(() => {
      if (token !== generation) { clearInterval(simTimer); simTimer = null; return; }
      const s = (performance.now() - t0) / 1000;
      const phrase = Math.sin(s * 1.9) > -0.45 ? 1 : 0.08;
      state.simulatedLevel = phrase * (0.22 + 0.36 * (0.5 + 0.5 * Math.sin(s * 11.5)));
    }, 60);
  }

  function playCaptionFallback(text, token, reason, meta = {}) {
    if (token !== generation) return false;
    clearTimers();
    if (reason === 'autoplay' && !state.muted) {
      state.autoplayBlocked = true;
      emit('autoplay-blocked');
    }
    state.speaking = true;
    emit('start', { text, silent: true, ...meta });
    startSimEnvelope(token);
    const duration = Math.min(11000, Math.max(3600, text.length * 210));
    simEndTimer = setTimeout(() => finish(token), duration);
    return true;
  }

  function releaseAudio() {
    if (current) {
      current.onplaying = current.onended = current.onerror = current.onstart = current.onend = null;
      try { current.stop?.(); current.disconnect?.(); current.pause?.(); current.removeAttribute?.('src'); current.load?.(); } catch (_) {}
      if (window.speechSynthesis && window.SpeechSynthesisUtterance && current instanceof window.SpeechSynthesisUtterance) window.speechSynthesis.cancel();
      current = null;
    }
    if (blobURL) { URL.revokeObjectURL(blobURL); blobURL = null; }
    usingAnalyser = false;
  }

  async function fetchMP3(text, token, mood = '') {
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      requestController = controller;
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const payload = { text, voice: state.voice, rate: state.rate };
        if (mood) payload.mood = mood;
        const response = await fetch('/api/tts', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload), signal: controller.signal,
        });
        if (!response.ok) throw Object.assign(new Error(`TTS ${response.status}`), { retryable: response.status >= 500 });
        const bytes = await response.arrayBuffer();
        if (!bytes.byteLength) throw new Error('Empty TTS audio');
        return bytes;
      } catch (error) {
        if (token !== generation || attempt || error.retryable === false) throw error;
      } finally { clearTimeout(timer); if (requestController === controller) requestController = null; }
    }
  }

  function started(text, meta, token, simulated) {
    if (token !== generation) return;
    state.autoplayBlocked = false;
    emit('autoplay-unlocked');
    state.speaking = true;
    if (simulated) startSimEnvelope(token);
    clearTimeout(hardWatchdog);
    hardWatchdog = setTimeout(() => { releaseAudio(); finish(token); }, 24000);
    emit('start', { text, ...meta });
  }

  function speechFallback(text, meta, token) {
    const synth = window.speechSynthesis, Utterance = window.SpeechSynthesisUtterance;
    const voice = synth?.getVoices().find(v => /^zh[-_]CN$/i.test(v.lang));
    if (!voice || !Utterance) return playCaptionFallback(text, token, 'error', meta);
    const utterance = new Utterance(text);
    utterance.voice = voice; utterance.lang = 'zh-CN'; current = utterance;
    utterance.onstart = () => started(text, meta, token, true);
    utterance.onend = () => finish(token);
    utterance.onerror = () => { if (token === generation) playCaptionFallback(text, token, 'error', meta); };
    hardWatchdog = setTimeout(() => { releaseAudio(); finish(token); }, 24000);
    synth.speak(utterance);
    return true;
  }

  const canStreamMSE = () =>
    typeof MediaSource === 'function'
    && typeof MediaSource.isTypeSupported === 'function'
    && MediaSource.isTypeSupported('audio/mpeg');

  function prefetch(text, mood = '') {
    if (!state.enabled || state.muted || !text) return;
    const payload = { text, voice: state.voice, rate: state.rate };
    if (mood) payload.mood = mood;
    fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  async function playStreamingMSE(text, meta, token) {
    const controller = new AbortController();
    requestController = controller;
    const timer = setTimeout(() => controller.abort(), 14000);
    const qs = new URLSearchParams({ text, voice: state.voice, rate: state.rate });
    if (meta?.mood) qs.set('mood', String(meta.mood));
    let response;
    try {
      response = await fetch(`/api/tts-stream?${qs.toString()}`, { signal: controller.signal, cache: 'no-store' });
      if (!response.ok || !response.body) throw new Error(`TTS stream ${response.status}`);
    } catch (e) {
      clearTimeout(timer);
      if (requestController === controller) requestController = null;
      throw e;
    }

    const reader = response.body.getReader();
    const first = await reader.read();
    clearTimeout(timer);
    if (token !== generation) { try { reader.cancel(); } catch (_) {} return false; }
    if (first.done || !first.value?.byteLength) {
      if (requestController === controller) requestController = null;
      throw new Error('Empty TTS stream');
    }

    const mediaSource = new MediaSource();
    blobURL = URL.createObjectURL(mediaSource);
    const audio = new Audio(blobURL);
    current = audio;

    let startedPlaying = false;
    audio.onplaying = () => {
      if (startedPlaying) return;
      startedPlaying = true;
      started(text, meta, token, true);
    };
    audio.onended = () => finish(token);
    audio.onerror = () => {
      if (token === generation) {
        releaseAudio();
        playCaptionFallback(text, token, 'error', meta);
      }
    };

    const queue = [first.value];
    let streamDone = false;
    mediaSource.addEventListener('sourceopen', () => {
      if (token !== generation || mediaSource.readyState !== 'open') return;
      let sb;
      try { sb = mediaSource.addSourceBuffer('audio/mpeg'); } catch (_) { return; }
      const pump = () => {
        if (token !== generation || sb.updating) return;
        if (queue.length) {
          try { sb.appendBuffer(queue.shift()); } catch (_) {}
        } else if (streamDone && mediaSource.readyState === 'open') {
          try { mediaSource.endOfStream(); } catch (_) {}
        }
      };
      sb.addEventListener('updateend', pump);
      pump();
      (async () => {
        try {
          while (token === generation) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value?.byteLength) {
              queue.push(value);
              pump();
            }
          }
        } catch (_) {
        } finally {
          streamDone = true;
          if (requestController === controller) requestController = null;
          pump();
        }
      })();
    }, { once: true });

    await audio.play();
    return token === generation;
  }

  async function say(text, meta = {}) {
    if (!state.enabled || !text) return false;
    stop();
    const token = generation;
    if (state.muted) return playCaptionFallback(text, token, 'muted', meta);
    if (state.stream !== false && canStreamMSE()) {
      try {
        const ok = await playStreamingMSE(text, meta, token);
        if (ok || token !== generation) return ok;
      } catch (err) {
        if (token !== generation) return false;
        releaseAudio();
        if (err?.name === 'NotAllowedError') return playCaptionFallback(text, token, 'autoplay', meta);
      }
    }
    let bytes;
    try { bytes = await fetchMP3(text, token, meta?.mood || ''); }
    catch (_) { return token === generation ? speechFallback(text, meta, token) : false; }
    if (token !== generation) return false;
    try {
      if (context?.state === 'running') {
        try {
          const decoded = await context.decodeAudioData(bytes.slice(0));
          if (token !== generation) return false;
          if (!analyser) {
            analyser = context.createAnalyser(); analyser.fftSize = 1024;
            analyser.smoothingTimeConstant = 0.78; analyser.connect(context.destination);
            buffer = new Uint8Array(analyser.fftSize);
          }
          const source = context.createBufferSource(); source.buffer = decoded;
          source.connect(analyser); current = source; usingAnalyser = true;
          source.onended = () => finish(token);
          source.start(); started(text, meta, token, false);
          return true;
        } catch (_) { releaseAudio(); }
      }
      if (token !== generation) return false;
      blobURL = URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' }));
      const audio = new Audio(blobURL); current = audio;
      audio.onplaying = () => started(text, meta, token, true);
      audio.onended = () => finish(token);
      audio.onerror = () => { if (token === generation) { releaseAudio(); playCaptionFallback(text, token, 'error', meta); } };
      await audio.play();
      return token === generation;
    } catch (error) {
      if (token !== generation) return false;
      releaseAudio();
      return playCaptionFallback(text, token, error?.name === 'NotAllowedError' ? 'autoplay' : 'error', meta);
    }
  }

  function unlockAudio() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && !context) {
      try { context = new Ctx(); } catch (_) {}
    }
    if (context && context.state === 'suspended') {
      context.resume().catch(() => {});
    }
    window.dispatchEvent(new CustomEvent('goldbach:unlock-audio'));
    if (state.autoplayBlocked && context?.state === 'running') {
      state.autoplayBlocked = false;
      emit('autoplay-unlocked');
    }
  }
  window.addEventListener('pointerdown', unlockAudio, { passive: true });
  window.addEventListener('keydown', unlockAudio, { passive: true });

  window.AnchorVoice = {
    say,
    prefetch,
    stop,
    unlock: unlockAudio,
    configure(patch) { Object.assign(state, patch || {}); },
    get speaking() { return state.speaking; },
    get autoplayBlocked() { return state.autoplayBlocked; },
    get level() {
      if (!state.speaking) {
        state.smoothedRms *= 0.7;
        return state.smoothedRms < 0.01 ? 0 : state.smoothedRms;
      }
      if (usingAnalyser && analyser && buffer && current && context && context.state === 'running') {
        analyser.getByteTimeDomainData(buffer);
        let sum = 0;
        for (const x of buffer) sum += ((x - 128) / 128) ** 2;
        const raw = Math.min(1, Math.sqrt(sum / buffer.length) * 2.5);
        state.smoothedRms = state.smoothedRms * 0.68 + raw * 0.32;
        if (state.smoothedRms > 0.02) return state.smoothedRms;
      }
      state.smoothedRms = state.smoothedRms * 0.65 + state.simulatedLevel * 0.35;
      return state.smoothedRms;
    },
    get enabled() { return state.enabled; },
    set enabled(v) {
      const next = Boolean(v);
      if (state.enabled && !next) stop();
      state.enabled = next;
    },
    get muted() { return state.muted; },
    set muted(v) { state.muted = Boolean(v); },
  };
})();
