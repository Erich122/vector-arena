// Connection, clock estimation and snapshot buffering. Also includes an
// optional artificial-latency mode so prediction can be demonstrated locally.
import { TICK_RATE } from '/shared/constants.js';
import { MSG, decode, encodeJoin, encodeInput, encodePing } from '/shared/protocol.js';

const TICK_MS = 1000 / TICK_RATE;

export class Net {
  constructor() {
    this.ws = null;
    this.myId = 0;
    this.room = '';
    this.roster = new Map();
    this.snapshots = [];        // decoded snapshots, oldest first, each with a players Map
    this.latest = null;
    this.tickOffset = null;     // serverTick ≈ now / TICK_MS + tickOffset
    this.ping = 0;
    this.fakeLag = 0;           // ms of round-trip latency added on top of the real one
    this.stats = { bytes: 0, snaps: 0, kbps: 0, snapRate: 0 };
    this.handlers = {};
    this.pingTimer = null;
    this.statTimer = null;
  }

  on(event, fn) { this.handlers[event] = fn; return this; }
  emit(event, ...args) { this.handlers[event]?.(...args); }

  connect({ name, color, room }) {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      ws.send(encodeJoin({ name, color, room }));
      this.pingTimer = setInterval(() => this.send(encodePing(performance.now())), 1000);
      this.statTimer = setInterval(() => {
        this.stats.kbps = this.stats.bytes / 1024;
        this.stats.snapRate = this.stats.snaps;
        this.stats.bytes = 0; this.stats.snaps = 0;
      }, 1000);
    };
    ws.onmessage = (e) => {
      const delay = this.fakeLag / 2;
      if (delay > 0) setTimeout(() => this.receive(e.data), delay);
      else this.receive(e.data);
    };
    ws.onclose = (e) => { this.cleanup(); this.emit('close', e.reason || 'Disconnected from server'); };
    ws.onerror = () => {};
  }

  disconnect() {
    if (this.ws) { this.ws.onclose = null; this.ws.close(); }
    this.cleanup();
  }

  cleanup() {
    clearInterval(this.pingTimer);
    clearInterval(this.statTimer);
    this.snapshots = [];
    this.latest = null;
    this.tickOffset = null;
    this.roster.clear();
  }

  send(bytes) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const delay = this.fakeLag / 2;
    if (delay > 0) setTimeout(() => ws.readyState === WebSocket.OPEN && ws.send(bytes), delay);
    else ws.send(bytes);
  }

  sendInput(input) { this.send(encodeInput(input)); }

  receive(data) {
    this.stats.bytes += data.byteLength;
    let msg;
    try { msg = decode(data); } catch (err) { console.warn('bad packet', err); return; }
    switch (msg.type) {
      case MSG.WELCOME:
        this.myId = msg.id;
        this.room = msg.room;
        this.emit('welcome', msg);
        break;
      case MSG.ERROR:
        this.emit('error', msg.message);
        break;
      case MSG.ROSTER:
        this.roster = new Map(msg.players.map((p) => [p.id, p]));
        this.emit('roster', this.roster);
        break;
      case MSG.PONG: {
        const rtt = performance.now() - msg.t;
        this.ping = this.ping ? this.ping * 0.8 + rtt * 0.2 : rtt;
        break;
      }
      case MSG.SNAPSHOT: {
        this.stats.snaps++;
        msg.players = new Map(msg.players.map((p) => [p.id, p]));
        msg.received = performance.now();
        const sample = msg.tick - msg.received / TICK_MS;
        if (this.tickOffset === null || Math.abs(sample - this.tickOffset) > 15) this.tickOffset = sample;
        else this.tickOffset += (sample - this.tickOffset) * 0.05;
        this.snapshots.push(msg);
        while (this.snapshots.length > 40) this.snapshots.shift();
        this.latest = msg;
        this.emit('snapshot', msg);
        break;
      }
    }
  }

  serverTickNow() {
    return this.tickOffset === null ? 0 : performance.now() / TICK_MS + this.tickOffset;
  }

  // Two snapshots surrounding a (fractional) tick, plus the blend factor.
  bracket(tick) {
    const s = this.snapshots;
    if (!s.length) return null;
    if (tick <= s[0].tick) return { a: s[0], b: s[0], t: 0 };
    for (let i = s.length - 1; i > 0; i--) {
      if (s[i - 1].tick <= tick) {
        const a = s[i - 1], b = s[i];
        if (tick >= b.tick) return { a: b, b, t: 0, ahead: tick - b.tick };
        return { a, b, t: (tick - a.tick) / (b.tick - a.tick) };
      }
    }
    return { a: s[0], b: s[0], t: 0 };
  }
}
