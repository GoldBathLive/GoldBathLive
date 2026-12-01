/* Pure scene clock: deterministic in tests and independent of rendering/audio. */
(function (root) {
  'use strict';
  class BroadcastScenes {
    constructor(now = Date.now()) {
      this.cycleAt = now;
      this.mode = 'auto';
      this.burstUntil = 0;
      this.chatUntil = 0;
      this.seen = new Set();
      this.initialized = false;
      this.seq = null;
    }
    update(records, controls, now = Date.now()) {
      const mode = controls.scene_mode || 'auto';
      if (mode !== this.mode) this.cycleAt = now;
      this.mode = mode;
      const accepted = records.filter(r => String(r.verdict || r.status || r.kind).toLowerCase() === 'accepted');
      const fresh = accepted.find(r => (r.run_id ?? r.id) != null && !this.seen.has(String(r.run_id ?? r.id)));
      const seq = Number(controls.breakthrough_seq || 0);
      const manual = this.seq !== null && seq > this.seq;
      const triggered = (this.initialized && !!fresh) || manual;
      accepted.forEach(r => { if ((r.run_id ?? r.id) != null) this.seen.add(String(r.run_id ?? r.id)); });
      this.initialized = true;
      this.seq = seq;
      if (triggered) this.burstUntil = now + 10000;
      return { triggered, manual, record: fresh || accepted[0] || null };
    }
    chat(now = Date.now()) {
      this.cycleAt = now;
      this.burstUntil = 0;
      this.chatUntil = now + 30000;
    }
    scene(now = Date.now(), chatting = false) {
      if (chatting || now < this.chatUntil) return 'overview';
      if (this.mode === 'breakthrough' || now < this.burstUntil) return 'breakthrough';
      if (this.mode !== 'auto') return this.mode;
      return (now - this.cycleAt) % 180000 < 150000 ? 'overview' : 'roadmap';
    }
  }
  if (typeof module !== 'undefined') module.exports = BroadcastScenes;
  else root.BroadcastScenes = BroadcastScenes;
})(globalThis);
