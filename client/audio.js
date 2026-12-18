// Procedural sound effects with the Web Audio API (no audio files).
export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.noise = null;
    try { this.muted = localStorage.getItem('vector.muted') === '1'; } catch { /* storage unavailable */ }
  }

  unlock() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.35;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.35;
    try { localStorage.setItem('vector.muted', this.muted ? '1' : '0'); } catch { /* ignore */ }
    return this.muted;
  }

  tone({ type = 'square', from, to, dur, vol = 0.2, delay = 0 }) {
    const c = this.ctx;
    if (!c || this.muted) return;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(from, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  burst({ dur, vol = 0.3, freq = 1200, q = 0.8, type = 'lowpass', sweepTo }) {
    const c = this.ctx;
    if (!c || this.muted) return;
    const t = c.currentTime;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  shoot(vol = 1) { this.tone({ type: 'square', from: 880, to: 220, dur: 0.07, vol: 0.06 * vol }); }
  hitMarker() { this.tone({ type: 'triangle', from: 1800, to: 1400, dur: 0.05, vol: 0.12 }); }
  hurt() { this.burst({ dur: 0.18, vol: 0.35, freq: 700, sweepTo: 200 }); }
  explode(vol = 1) {
    this.burst({ dur: 0.6, vol: 0.45 * vol, freq: 1400, sweepTo: 80 });
    this.tone({ type: 'sine', from: 160, to: 40, dur: 0.5, vol: 0.3 * vol });
  }
  dash() { this.burst({ dur: 0.22, vol: 0.18, freq: 400, type: 'bandpass', q: 2, sweepTo: 2400 }); }
  pickup() {
    [523, 659, 784].forEach((f, i) => this.tone({ type: 'triangle', from: f, to: f * 1.01, dur: 0.12, vol: 0.12, delay: i * 0.06 }));
  }
  kill() { this.tone({ type: 'sawtooth', from: 440, to: 880, dur: 0.18, vol: 0.1 }); }
  spawn() { this.tone({ type: 'sine', from: 220, to: 660, dur: 0.35, vol: 0.12 }); }
}
