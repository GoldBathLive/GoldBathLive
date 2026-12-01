(() => {
  'use strict';
  const stage = document.getElementById('anchor-video-stage');
  const canvas = document.getElementById('anchor-hd');
  if (!stage || !canvas) return;
  const clips = Object.fromEntries([...stage.querySelectorAll('video')].map(v => [v.dataset.clip, v]));
  let failed = false, active = null, speaking = false, mood = 'speaking', generation = 0;
  const timers = new Map();
  function fallback() {
    failed = true;
    generation++;
    window.__goldbachAnchorVideoActive = false;
    stage.hidden = true;
    canvas.hidden = false;
    Object.values(clips).forEach(v => { v.pause(); v.classList.remove('is-active'); });
    timers.forEach(clearTimeout);
    timers.clear();
  }
  async function show(name) {
    const v = clips[name]?.readyState >= 2 ? clips[name] : clips.speaking;
    if (failed || !v || active === v) return;
    const turn = ++generation;
    clearTimeout(timers.get(v));
    try { await v.play(); } catch (_) { fallback(); return; }
    if (failed || turn !== generation) { if (active !== v) v.pause(); return; }
    const previous = active;
    active = v;
    Object.values(clips).forEach(layer => layer.classList.toggle('is-active', layer === v));
    if (previous) timers.set(previous, setTimeout(() => { if (active !== previous) previous.pause(); }, 340));
  }
  function ready() {
    if (failed || clips.idle.readyState < 2 || clips.speaking.readyState < 2) return;
    window.__goldbachAnchorVideoActive = true;
    stage.hidden = false;
    canvas.hidden = true;
    show(speaking ? mood : 'idle');
  }
  addEventListener('anchorvoice:start', e => {
    speaking = true;
    mood = e.detail?.mood === 'happy' ? 'happy' : ['curious', 'playful'].includes(e.detail?.mood) ? 'curious' : 'speaking';
    stage.classList.add('is-speaking');
    if (window.__goldbachAnchorVideoActive) show(mood);
  });
  addEventListener('anchorvoice:end', () => {
    speaking = false;
    stage.classList.remove('is-speaking');
    if (window.__goldbachAnchorVideoActive) show('idle');
  });
  // Probe availability without requesting missing media (avoids 404 console noise).
  fetch('/api/anchor-video', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).then(info => {
    if (!info || !['idle', 'speaking'].every(name => info.clips?.includes(name))) return;
    for (const [name, v] of Object.entries(clips)) {
      if (!info.clips.includes(name)) continue;
      v.muted = true;
      v.addEventListener('loadeddata', ready);
      v.addEventListener('error', fallback);
      v.src = `/assets/anchor-video/${name}.webm`;
      v.load();
    }
  }).catch(() => {});
})();
