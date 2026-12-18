// Procedural audio with the Web Audio API: sound effects and a synthwave
// soundtrack, all generated in code (no audio files).
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

export class Sfx {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.noise = null;
    this.muted = store.get('vector.muted') === '1';
    this.musicOn = store.get('vector.music') !== '0';
    this.music = null;
  }

  unlock() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    const comp = this.ctx.createDynamicsCompressor();
    comp.connect(this.ctx.destination);
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.4;
    this.master.connect(comp);
    this.sfxBus = this.ctx.createGain();
    this.sfxBus.connect(this.master);
    this.musicBus = this.ctx.createGain();
    this.musicBus.gain.value = this.musicOn ? 0.55 : 0;
    this.musicBus.connect(this.master);
    const len = this.ctx.sampleRate;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.4;
    store.set('vector.muted', this.muted ? '1' : '0');
    return this.muted;
  }

  toggleMusic() {
    this.musicOn = !this.musicOn;
    if (this.musicBus) this.musicBus.gain.setTargetAtTime(this.musicOn ? 0.55 : 0, this.ctx.currentTime, 0.2);
    store.set('vector.music', this.musicOn ? '1' : '0');
    if (this.musicOn) this.startMusic();
    return this.musicOn;
  }

  // ---------- primitives ----------
  tone({ type = 'square', from, to, dur, vol = 0.2, delay = 0, out }) {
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
    o.connect(g).connect(out || this.sfxBus);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  burst({ dur, vol = 0.3, freq = 1200, q = 0.8, type = 'lowpass', sweepTo, at, out }) {
    const c = this.ctx;
    if (!c || this.muted) return;
    const t = at ?? c.currentTime;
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
    src.connect(f).connect(g).connect(out || this.sfxBus);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  // ---------- effects ----------
  shoot(vol = 1) { this.tone({ type: 'square', from: 880, to: 220, dur: 0.07, vol: 0.06 * vol }); }
  scatter() {
    this.burst({ dur: 0.22, vol: 0.4, freq: 2600, sweepTo: 300 });
    this.tone({ type: 'square', from: 300, to: 60, dur: 0.15, vol: 0.12 });
  }
  rail() {
    this.tone({ type: 'sawtooth', from: 2400, to: 90, dur: 0.45, vol: 0.13 });
    this.tone({ type: 'sine', from: 160, to: 40, dur: 0.4, vol: 0.25 });
    this.burst({ dur: 0.3, vol: 0.18, freq: 5000, type: 'highpass' });
  }
  rocket() { this.burst({ dur: 0.35, vol: 0.25, freq: 300, type: 'bandpass', q: 1.5, sweepTo: 1600 }); }
  boom(vol = 1) {
    this.burst({ dur: 0.9, vol: 0.6 * vol, freq: 900, sweepTo: 50 });
    this.tone({ type: 'sine', from: 110, to: 30, dur: 0.7, vol: 0.45 * vol });
  }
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
  weaponPickup() {
    [392, 523, 659, 1046].forEach((f, i) => this.tone({ type: 'square', from: f, to: f, dur: 0.09, vol: 0.07, delay: i * 0.05 }));
  }
  kill() { this.tone({ type: 'sawtooth', from: 440, to: 880, dur: 0.18, vol: 0.1 }); }
  spawn() { this.tone({ type: 'sine', from: 220, to: 660, dur: 0.35, vol: 0.12 }); }
  announce() {
    this.tone({ type: 'sawtooth', from: 220, to: 220, dur: 0.5, vol: 0.08 });
    this.tone({ type: 'sawtooth', from: 330, to: 330, dur: 0.5, vol: 0.06, delay: 0.02 });
    this.tone({ type: 'square', from: 880, to: 1760, dur: 0.25, vol: 0.05 });
  }
  fanfare() {
    [523, 659, 784, 1046, 784, 1046].forEach((f, i) => this.tone({ type: 'square', from: f, to: f, dur: i === 5 ? 0.6 : 0.14, vol: 0.08, delay: i * 0.13 }));
  }

  // ---------- music: 112 BPM synthwave in A minor (Am – F – C – G) ----------
  startMusic() {
    if (!this.ctx || this.music || !this.musicOn) return;
    const c = this.ctx;
    const bus = this.musicBus;
    // A feedback delay gives the arpeggio its wide synthwave echo.
    const delay = c.createDelay(1);
    delay.delayTime.value = (60 / 112) * 0.75;
    const fb = c.createGain(); fb.gain.value = 0.38;
    const wet = c.createGain(); wet.gain.value = 0.35;
    delay.connect(fb).connect(delay);
    delay.connect(wet).connect(bus);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
    lp.connect(bus);

    const step = 60 / 112 / 4; // sixteenth note
    const chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]; // MIDI notes
    const roots = [33, 29, 36, 31];
    const hz = (m) => 440 * 2 ** ((m - 69) / 12);
    let n = 0;
    let next = c.currentTime + 0.1;

    const note = (type, freq, t, dur, vol, dest, cutoff) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = type; o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      if (cutoff) {
        const f = c.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 6;
        f.frequency.setValueAtTime(cutoff * 3, t); f.frequency.exponentialRampToValueAtTime(cutoff, t + dur);
        o.connect(f).connect(g);
      } else o.connect(g);
      g.connect(dest);
      o.start(t); o.stop(t + dur + 0.05);
    };

    const schedule = () => {
      while (next < c.currentTime + 0.15) {
        const bar = Math.floor(n / 16) % 4, s = n % 16;
        const chord = chords[bar], root = roots[bar];
        if (s % 2 === 0) note('sawtooth', hz(root + (s % 4 === 2 ? 12 : 0)), next, step * 1.8, 0.16, lp, 220);
        note('square', hz(chord[s % 3] + 12 + (s >= 8 ? 12 : 0)), next, step * 0.9, 0.035, delay, 1800);
        note('square', hz(chord[s % 3] + 12 + (s >= 8 ? 12 : 0)), next, step * 0.9, 0.03, lp);
        if (s % 4 === 0) { // kick
          const o = c.createOscillator(), g = c.createGain();
          o.frequency.setValueAtTime(130, next); o.frequency.exponentialRampToValueAtTime(40, next + 0.18);
          g.gain.setValueAtTime(0.5, next); g.gain.exponentialRampToValueAtTime(0.0001, next + 0.25);
          o.connect(g).connect(bus); o.start(next); o.stop(next + 0.3);
        }
        if (s === 4 || s === 12) this.burst({ dur: 0.18, vol: 0.22, freq: 1800, type: 'bandpass', q: 0.7, at: next, out: bus });
        if (s % 2 === 1) this.burst({ dur: 0.04, vol: 0.07, freq: 8000, type: 'highpass', at: next, out: bus });
        if (s === 0 && bar === 0) { // long pad swell at the top of the progression
          for (const m of chords[0]) note('triangle', hz(m), next, step * 30, 0.03, delay);
        }
        n++;
        next += step;
      }
    };
    this.music = setInterval(schedule, 40);
    schedule();
  }

  stopMusic() { clearInterval(this.music); this.music = null; }
}
