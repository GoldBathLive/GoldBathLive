/* Pixel-aligned HD Live2D expression compositor: smooth non-jittery lip-sync, uniform breathing, crisp face. */
(() => {
  'use strict';

  const canvas = document.getElementById('anchor-hd');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const w = 896;
  const h = 1200;
  canvas.width = w;
  canvas.height = h;

  const composite = document.createElement('canvas');
  composite.width = w;
  composite.height = h;
  const c = composite.getContext('2d');

  const layer = document.createElement('canvas');
  layer.width = w;
  layer.height = h;
  const l = layer.getContext('2d');

  const images = {};
  const names = ['base', 'blink', 'speak_mid', 'speak_open'];

  const smoothstep = (e0, e1, x) => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };

  function overlay(image, x, y, rw, rh, alpha) {
    if (!image || alpha < 0.01) return;
    l.clearRect(0, 0, w, h);
    l.globalCompositeOperation = 'source-over';
    l.drawImage(image, 0, 0);
    l.globalCompositeOperation = 'destination-in';
    l.save();
    l.translate(x + rw / 2, y + rh / 2);
    l.scale(rw / 2, rh / 2);
    const gradient = l.createRadialGradient(0, 0, 0.66, 0, 0, 1);
    gradient.addColorStop(0, 'rgba(0,0,0,1)');
    gradient.addColorStop(1, 'rgba(0,0,0,0)');
    l.fillStyle = gradient;
    l.fillRect(-1, -1, 2, 2);
    l.restore();
    c.save();
    c.globalAlpha = Math.min(1, alpha);
    c.drawImage(layer, 0, 0);
    c.restore();
  }

  let last = 0;
  let blinkStart = 0;
  let nextBlink = performance.now() + 3400 + Math.random() * 3200;
  let doubleBlink = false;
  let mouth = 0;
  let angle = 0;
  let velocity = 0;
  let wasSpeaking = false;
  let nodUntil = 0;

  window.addEventListener('anchorvoice:start', () => {
    nodUntil = performance.now() + 950;
  });

  function frame(now) {
    if (window.__goldbachAnchorVideoActive) {
      setTimeout(() => requestAnimationFrame(frame), 500);
      return;
    }
    if (last && now - last < 31) {
      requestAnimationFrame(frame);
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000 || 0.033);
    last = now;

    // 1. Natural relaxed eye blink (3.4–6.6s, occasional double-blink, 155ms curve)
    if (now >= nextBlink && !blinkStart) {
      blinkStart = now;
      doubleBlink = Math.random() < 0.16;
    }
    let blink = 0;
    if (blinkStart) {
      const t = now - blinkStart;
      if (t < 155) {
        blink = Math.sin((Math.PI * t) / 155);
      } else {
        blinkStart = 0;
        nextBlink = now + (doubleBlink ? 190 : 3400 + Math.random() * 3200);
        doubleBlink = false;
      }
    }

    // 2. Smooth, non-jittery syllable-paced lip-sync (no 20Hz strobing!)
    const speaking = Boolean(window.AnchorVoice?.speaking);
    if (speaking && !wasSpeaking) nodUntil = now + 950;
    wasSpeaking = speaking;

    const rawLvl = speaking ? (window.AnchorVoice.level || 0) : 0;
    // Gentle mapping with noise floor deadband (<0.05 = closed) and soft upper compression
    const target = speaking ? smoothstep(0.05, 0.72, rawLvl) : 0;
    // Syllable-speed damped follow + max velocity clamp so jaw never snaps violently
    const rate = target > mouth ? 8.5 : 5.2;
    const step = (target - mouth) * (1 - Math.exp(-dt * rate));
    const maxStep = dt * 4.2;
    mouth += Math.max(-maxStep, Math.min(maxStep, step));
    if (!speaking && mouth < 0.01) mouth = 0;

    // Clean crossfade: closed -> speak_mid -> speak_open (no harsh double stacking!)
    const openAlpha = smoothstep(0.48, 0.88, mouth);
    const midAlpha = smoothstep(0.06, 0.44, mouth) * (1 - openAlpha * 0.85);

    // 3. Calm critically-damped micro head tilt + gentle welcome/speech nod
    const desired = Math.sin(now / 4600) * 0.32
      + (now < nodUntil ? -0.65 * Math.sin(((nodUntil - now) / 950) * Math.PI) : 0);
    const omega = 2.8;
    velocity += (omega * omega * (desired - angle) - 2 * omega * velocity) * dt;
    angle += velocity * dt;

    // Composite HD bust
    c.clearRect(0, 0, w, h);
    c.drawImage(images.base, 0, 0);
    overlay(images.blink, 343, 285, 225, 85, blink);
    overlay(images.speak_mid, 410, 375, 100, 72, midAlpha);
    overlay(images.speak_open, 410, 375, 100, 72, openAlpha);

    // Render with strict UNIFORM breathing scale (zero aspect-ratio distortion!)
    // and smooth lower-garment sway only below y > 760 so head/face/mic stay 100% razor-crisp
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h);
    ctx.rotate((angle * Math.PI) / 180);
    const breathe = Math.sin((now * Math.PI * 2 * 0.24) / 1000);
    const s = 1 + breathe * 0.0032;
    ctx.scale(s, s);
    ctx.translate(-w / 2, -h);

    ctx.drawImage(composite, 0, 0, w, 760, 0, 0, w, 760);
    for (let y = 760; y < h; y += 8) {
      const norm = (y - 760) / (h - 760);
      const dx = Math.sin(now / 1900 + y / 160) * 1.15 * norm * norm;
      const sh = Math.min(8, h - y);
      ctx.drawImage(composite, 0, y, w, sh, dx, y, w, sh);
    }
    ctx.restore();

    requestAnimationFrame(frame);
  }

  Promise.all(names.map(name => new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => { images[name] = im; resolve(); };
    im.onerror = reject;
    im.src = `/assets/anchor-hd/${name}.png`;
  }))).then(() => requestAnimationFrame(frame)).catch(() => {});
})();
