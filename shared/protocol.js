// Compact little-endian binary protocol shared by client and server.
// Every message starts with a one-byte type.

export const MSG = {
  // client -> server
  JOIN: 1, INPUT: 2, PING: 3,
  // server -> client
  WELCOME: 10, SNAPSHOT: 11, ROSTER: 12, PONG: 13, ERROR: 14,
};

export const EVT = { KILL: 1, HIT: 2, PICKUP: 3, SPAWN: 4, RAIL: 5, EXPLODE: 6, ROUND_END: 7, ROUND_START: 8 };
export const PFLAG = { ALIVE: 1, SPAWN_SHIELD: 2 };

const enc = new TextEncoder();
const dec = new TextDecoder();

export class Writer {
  constructor(size = 256) {
    this.buf = new ArrayBuffer(size);
    this.view = new DataView(this.buf);
    this.o = 0;
  }
  ensure(n) {
    if (this.o + n <= this.buf.byteLength) return;
    let size = this.buf.byteLength * 2;
    while (size < this.o + n) size *= 2;
    const next = new ArrayBuffer(size);
    new Uint8Array(next).set(new Uint8Array(this.buf, 0, this.o));
    this.buf = next;
    this.view = new DataView(next);
  }
  u8(v) { this.ensure(1); this.view.setUint8(this.o, v); this.o += 1; return this; }
  u16(v) { this.ensure(2); this.view.setUint16(this.o, v, true); this.o += 2; return this; }
  i16(v) { this.ensure(2); this.view.setInt16(this.o, v, true); this.o += 2; return this; }
  u32(v) { this.ensure(4); this.view.setUint32(this.o, v >>> 0, true); this.o += 4; return this; }
  f32(v) { this.ensure(4); this.view.setFloat32(this.o, v, true); this.o += 4; return this; }
  f64(v) { this.ensure(8); this.view.setFloat64(this.o, v, true); this.o += 8; return this; }
  str(s) {
    const bytes = enc.encode(s).subarray(0, 255);
    this.u8(bytes.length);
    this.ensure(bytes.length);
    new Uint8Array(this.buf, this.o, bytes.length).set(bytes);
    this.o += bytes.length;
    return this;
  }
  done() { return new Uint8Array(this.buf, 0, this.o); }
}

export class Reader {
  constructor(data) {
    const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
    this.view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    this.bytes = u8;
    this.o = 0;
  }
  need(n) { if (this.o + n > this.view.byteLength) throw new RangeError('message truncated'); }
  u8() { this.need(1); return this.view.getUint8(this.o++); }
  u16() { this.need(2); const v = this.view.getUint16(this.o, true); this.o += 2; return v; }
  i16() { this.need(2); const v = this.view.getInt16(this.o, true); this.o += 2; return v; }
  u32() { this.need(4); const v = this.view.getUint32(this.o, true); this.o += 4; return v; }
  f32() { this.need(4); const v = this.view.getFloat32(this.o, true); this.o += 4; return v; }
  f64() { this.need(8); const v = this.view.getFloat64(this.o, true); this.o += 8; return v; }
  str() {
    const n = this.u8();
    this.need(n);
    const s = dec.decode(this.bytes.subarray(this.o, this.o + n));
    this.o += n;
    return s;
  }
}

// ---------- client -> server ----------
export const encodeJoin = ({ name, color, room }) =>
  new Writer(64).u8(MSG.JOIN).str(name).u8(color).str(room).done();
export const encodeInput = ({ seq, buttons, aim }) =>
  new Writer(16).u8(MSG.INPUT).u32(seq).u8(buttons).f32(aim).done();
export const encodePing = (t) => new Writer(16).u8(MSG.PING).f64(t).done();

// ---------- server -> client ----------
export const encodeWelcome = ({ id, room, tick }) =>
  new Writer(32).u8(MSG.WELCOME).u16(id).str(room).u32(tick).done();
export const encodePong = (t) => new Writer(16).u8(MSG.PONG).f64(t).done();
export const encodeError = (message) => new Writer(64).u8(MSG.ERROR).str(message).done();

export function encodeRoster(players) {
  const w = new Writer(256).u8(MSG.ROSTER).u8(players.length);
  for (const p of players) w.u16(p.id).u8(p.color).u8(p.bot ? 1 : 0).str(p.name);
  return w.done();
}

// The snapshot is written once per room per send and only the ack field
// differs per client, so it is patched in place at a fixed offset.
export const SNAPSHOT_ACK_OFFSET = 5;

export function encodeSnapshot({ tick, ack = 0, phase = 0, timeLeft = 0, players, bullets, pickupMask, crates = [], events }) {
  const w = new Writer(1024).u8(MSG.SNAPSHOT).u32(tick).u32(ack).u8(phase).u16(timeLeft);
  w.u8(players.length);
  for (const p of players) {
    w.u16(p.id).f32(p.x).f32(p.y).f32(p.vx).f32(p.vy).f32(p.aim)
      .u8(Math.max(0, Math.ceil(p.hp))).u8(Math.ceil(p.shield)).u8(p.flags)
      .u8(p.dashT).u8(p.dashCd).u8(p.fireCd).u16(p.overdrive).u8(p.respawn)
      .u16(p.score).u16(p.deaths).u8(Math.min(255, p.streak)).u8(p.weapon).u8(p.ammo);
  }
  w.u16(bullets.length);
  for (const b of bullets) w.u16(b.id).u16(b.owner).u8(b.kind).f32(b.x0).f32(b.y0).f32(b.angle).u32(b.spawnTick);
  w.u16(pickupMask);
  w.u8(crates.length);
  for (const c of crates) w.u8(c);
  w.u8(events.length);
  for (const e of events) {
    w.u8(e.type);
    if (e.type === EVT.KILL) w.u16(e.killer).u16(e.victim);
    else if (e.type === EVT.HIT) w.u16(e.target).u16(e.attacker).u8(e.dmg).i16(Math.round(e.x)).i16(Math.round(e.y));
    else if (e.type === EVT.PICKUP) w.u16(e.player).u8(e.index);
    else if (e.type === EVT.SPAWN) w.u16(e.player);
    else if (e.type === EVT.RAIL) w.u16(e.owner).i16(Math.round(e.x0)).i16(Math.round(e.y0)).i16(Math.round(e.x1)).i16(Math.round(e.y1));
    else if (e.type === EVT.EXPLODE) w.u16(e.owner).i16(Math.round(e.x)).i16(Math.round(e.y));
    else if (e.type === EVT.ROUND_END) w.u16(e.winner);
  }
  return w.done();
}

export function setSnapshotAck(bytes, ack) {
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setUint32(SNAPSHOT_ACK_OFFSET, ack >>> 0, true);
}

// ---------- decoding (both directions) ----------
export function decode(data) {
  const r = new Reader(data);
  const type = r.u8();
  switch (type) {
    case MSG.JOIN: return { type, name: r.str(), color: r.u8(), room: r.str() };
    case MSG.INPUT: return { type, seq: r.u32(), buttons: r.u8(), aim: r.f32() };
    case MSG.PING: return { type, t: r.f64() };
    case MSG.PONG: return { type, t: r.f64() };
    case MSG.WELCOME: return { type, id: r.u16(), room: r.str(), tick: r.u32() };
    case MSG.ERROR: return { type, message: r.str() };
    case MSG.ROSTER: {
      const n = r.u8();
      const players = [];
      for (let i = 0; i < n; i++) players.push({ id: r.u16(), color: r.u8(), bot: r.u8() === 1, name: r.str() });
      return { type, players };
    }
    case MSG.SNAPSHOT: {
      const tick = r.u32(), ack = r.u32(), phase = r.u8(), timeLeft = r.u16();
      const np = r.u8();
      const players = [];
      for (let i = 0; i < np; i++) {
        players.push({
          id: r.u16(), x: r.f32(), y: r.f32(), vx: r.f32(), vy: r.f32(), aim: r.f32(),
          hp: r.u8(), shield: r.u8(), flags: r.u8(), dashT: r.u8(), dashCd: r.u8(), fireCd: r.u8(),
          overdrive: r.u16(), respawn: r.u8(), score: r.u16(), deaths: r.u16(), streak: r.u8(),
          weapon: r.u8(), ammo: r.u8(),
        });
      }
      const nb = r.u16();
      const bullets = [];
      for (let i = 0; i < nb; i++) {
        bullets.push({ id: r.u16(), owner: r.u16(), kind: r.u8(), x0: r.f32(), y0: r.f32(), angle: r.f32(), spawnTick: r.u32() });
      }
      const pickupMask = r.u16();
      const nc = r.u8();
      const crates = [];
      for (let i = 0; i < nc; i++) crates.push(r.u8());
      const ne = r.u8();
      const events = [];
      for (let i = 0; i < ne; i++) {
        const et = r.u8();
        if (et === EVT.KILL) events.push({ type: et, killer: r.u16(), victim: r.u16() });
        else if (et === EVT.HIT) events.push({ type: et, target: r.u16(), attacker: r.u16(), dmg: r.u8(), x: r.i16(), y: r.i16() });
        else if (et === EVT.PICKUP) events.push({ type: et, player: r.u16(), index: r.u8() });
        else if (et === EVT.SPAWN) events.push({ type: et, player: r.u16() });
        else if (et === EVT.RAIL) events.push({ type: et, owner: r.u16(), x0: r.i16(), y0: r.i16(), x1: r.i16(), y1: r.i16() });
        else if (et === EVT.EXPLODE) events.push({ type: et, owner: r.u16(), x: r.i16(), y: r.i16() });
        else if (et === EVT.ROUND_END) events.push({ type: et, winner: r.u16() });
        else if (et === EVT.ROUND_START) events.push({ type: et });
        else throw new Error(`unknown event ${et}`);
      }
      return { type, tick, ack, phase, timeLeft, players, bullets, pickupMask, crates, events };
    }
    default:
      throw new Error(`unknown message type ${type}`);
  }
}
