// One match: players, bots, bullets and pickups, simulated at a fixed tick.
import {
  MAX_HP, MAX_SHIELD, RESPAWN_TICKS, SPAWN_SHIELD_TICKS, OVERDRIVE_TICKS,
  PLAYER_RADIUS, PICKUP_RADIUS, PICKUP, PICKUP_RESPAWN,
  HEALTH_AMOUNT, MIN_COMBATANTS, MAX_HUMANS_PER_ROOM, SNAPSHOT_EVERY, COLORS, NAME_MAX,
  WEAPON, WEAPONS, SHOT, SHOTS, ROCKET_SPLASH, ROCKET_SPLASH_DAMAGE, ROCKET_KNOCKBACK, SELF_DAMAGE_SCALE,
  ROUND_TICKS, INTERMISSION_TICKS, PHASE, TICK_RATE,
} from '../shared/constants.js';
import { SPAWNS, PICKUPS } from '../shared/map.js';
import { createPlayerState, stepPlayer, shotsFor, railTrace, bulletPos, firstWallHit, segmentCircle } from '../shared/sim.js';
import {
  MSG, EVT, PFLAG, decode, encodeWelcome, encodeRoster, encodeSnapshot, setSnapshotAck, encodePong,
} from '../shared/protocol.js';
import { Bot, botName } from './bot.js';

const INPUT_BUDGET_MAX = 4;     // inputs a client may "bank" to absorb network jitter
const INPUT_QUEUE_MAX = 30;     // anything beyond this is dropped (flooding)
const SLOW_CLIENT_BYTES = 256 * 1024;

export function cleanName(raw) {
  const name = String(raw ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, NAME_MAX);
  return name || 'Pilot';
}

const randomWeapon = () => 1 + Math.floor(Math.random() * 3);

export class Room {
  constructor(code, { isPublic = false, minCombatants = MIN_COMBATANTS, roundTicks = ROUND_TICKS } = {}) {
    this.code = code;
    this.isPublic = isPublic;
    this.minCombatants = minCombatants;
    this.tick = 0;
    this.players = new Map();
    this.nextId = 1;
    this.bullets = [];
    this.nextBulletId = 1;
    this.events = [];
    this.pickups = PICKUPS.map((p, index) => ({ ...p, index, active: true, timer: 0, weapon: randomWeapon() }));
    this.roundTicks = roundTicks;
    this.phase = PHASE.PLAY;
    this.phaseEnd = roundTicks;
    this.rosterDirty = true;
    this.emptySince = Date.now();
    this.stats = { bytesOut: 0 };
    this.balanceBots();
  }

  get humans() { let n = 0; for (const p of this.players.values()) if (!p.bot) n++; return n; }
  get isFull() { return this.humans >= MAX_HUMANS_PER_ROOM; }

  createPlayer({ name, color, bot = null, conn = null }) {
    const id = this.nextId++;
    if (this.nextId > 65000) this.nextId = 1;
    const p = {
      id, name, color, bot, conn,
      state: createPlayerState(), hp: MAX_HP, shield: 0, alive: false, respawn: 1, spawnShield: 0,
      score: 0, deaths: 0, streak: 0,
      inputs: [], budget: INPUT_BUDGET_MAX, lastSeq: 0,
    };
    this.players.set(id, p);
    this.rosterDirty = true;
    return p;
  }

  addHuman(conn, { name, color }) {
    const p = this.createPlayer({ name: cleanName(name), color: (color >>> 0) % COLORS.length, conn });
    this.balanceBots();
    conn.send(encodeWelcome({ id: p.id, room: this.code, tick: this.tick }));
    conn.on('message', (data) => this.onMessage(p, data));
    return p;
  }

  removePlayer(id) {
    if (!this.deletePlayer(id)) return;
    this.balanceBots();
    if (this.humans === 0) this.emptySince = Date.now();
  }

  deletePlayer(id) {
    if (!this.players.delete(id)) return false;
    this.bullets = this.bullets.filter((b) => b.owner !== id);
    this.rosterDirty = true;
    return true;
  }

  balanceBots() {
    const bots = [...this.players.values()].filter((p) => p.bot);
    let total = this.players.size;
    const taken = new Set([...this.players.values()].map((p) => p.name));
    const used = new Set([...this.players.values()].map((p) => p.color));
    while (total < this.minCombatants) {
      const name = botName(taken);
      taken.add(name);
      const color = [...COLORS.keys()].find((c) => !used.has(c)) ?? Math.floor(Math.random() * COLORS.length);
      used.add(color);
      this.createPlayer({ name, color, bot: new Bot() });
      total++;
    }
    while (total > this.minCombatants && bots.length) {
      this.deletePlayer(bots.pop().id);
      total--;
    }
  }

  onMessage(p, data) {
    let msg;
    try { msg = decode(data); } catch { p.conn.close(1007, 'bad message'); return; }
    if (msg.type === MSG.INPUT) {
      if (msg.seq <= p.lastSeq || !Number.isFinite(msg.aim)) return;
      if (p.inputs.length >= INPUT_QUEUE_MAX) p.inputs.shift();
      p.inputs.push({ seq: msg.seq, buttons: msg.buttons & 63, aim: msg.aim });
    } else if (msg.type === MSG.PING) {
      p.conn.send(encodePong(msg.t));
    }
  }

  // ---------- simulation ----------
  step() {
    this.tick++;
    if (this.tick >= this.phaseEnd) {
      if (this.phase === PHASE.PLAY) this.endRound(); else this.startRound();
    }
    for (const p of this.players.values()) this.stepPlayer(p);
    this.stepBullets();
    this.stepPickups();
    if (this.tick % SNAPSHOT_EVERY === 0) this.broadcast();
  }

  stepPlayer(p) {
    if (p.spawnShield > 0) p.spawnShield--;
    if (!p.alive && --p.respawn <= 0) this.spawn(p);

    if (p.bot) {
      if (p.alive) this.applyInput(p, p.bot.think(this, p));
      return;
    }
    // Token bucket: one input per tick on average, a few banked for jitter.
    // This stops a fast client clock from turning into a speed hack.
    p.budget = Math.min(INPUT_BUDGET_MAX, p.budget + 1);
    while (p.inputs.length && p.budget >= 1) {
      const input = p.inputs.shift();
      p.budget--;
      p.lastSeq = input.seq;
      if (p.alive) this.applyInput(p, input);
    }
  }

  // ---------- rounds ----------
  endRound() {
    this.phase = PHASE.INTERMISSION;
    this.phaseEnd = this.tick + INTERMISSION_TICKS;
    let winner = null;
    for (const p of this.players.values()) {
      if (!winner || p.score > winner.score || (p.score === winner.score && p.deaths < winner.deaths)) winner = p;
    }
    this.events.push({ type: EVT.ROUND_END, winner: winner ? winner.id : 0 });
  }

  startRound() {
    this.phase = PHASE.PLAY;
    this.phaseEnd = this.tick + this.roundTicks;
    this.bullets = [];
    for (const pk of this.pickups) { pk.active = true; pk.timer = 0; pk.weapon = randomWeapon(); }
    for (const p of this.players.values()) {
      p.score = 0; p.deaths = 0; p.streak = 0;
      p.alive = false; p.respawn = 1;
    }
    this.events.push({ type: EVT.ROUND_START });
  }

  applyInput(p, input) {
    const w = stepPlayer(p.state, input);
    if (w < 0) return;
    if (w === WEAPON.RAIL) { this.fireRail(p); return; }
    for (const shot of shotsFor(w, p.state)) {
      this.bullets.push({ ...shot, id: this.nextBulletId, owner: p.id, spawnTick: this.tick });
      this.nextBulletId = (this.nextBulletId % 65535) + 1;
    }
  }

  fireRail(p) {
    const targets = [];
    for (const o of this.players.values()) if (o.alive) targets.push({ id: o.id, x: o.state.x, y: o.state.y, ref: o });
    const r = railTrace(p.state, targets, p.id);
    this.events.push({ type: EVT.RAIL, owner: p.id, x0: r.x0, y0: r.y0, x1: r.x1, y1: r.y1 });
    if (r.victim) this.damage(r.victim.ref, p.id, r.x1, r.y1, WEAPONS[WEAPON.RAIL].damage);
  }

  explode(x, y, ownerId, direct) {
    this.events.push({ type: EVT.EXPLODE, owner: ownerId, x, y });
    for (const p of this.players.values()) {
      if (!p.alive) continue;
      let dx = p.state.x - x, dy = p.state.y - y;
      const d = Math.hypot(dx, dy);
      let k;
      if (p === direct) k = 1;
      else if (d < ROCKET_SPLASH + PLAYER_RADIUS) k = 1 - Math.max(0, d - PLAYER_RADIUS) / ROCKET_SPLASH;
      else continue;
      if (d > 0.01) { dx /= d; dy /= d; } else { dx = -Math.cos(p.state.aim); dy = -Math.sin(p.state.aim); }
      p.state.vx += dx * ROCKET_KNOCKBACK * k;
      p.state.vy += dy * ROCKET_KNOCKBACK * k;
      p.state.dashT = Math.max(p.state.dashT, 10); // briefly airborne: no steering
      let dmg = ROCKET_SPLASH_DAMAGE * k + (p === direct ? SHOTS[SHOT.ROCKET].damage : 0);
      if (p.id === ownerId) dmg *= SELF_DAMAGE_SCALE;
      this.damage(p, ownerId, p.state.x, p.state.y, Math.round(dmg));
    }
  }

  spawn(p) {
    // Pick the spawn point farthest from every living enemy.
    let best = SPAWNS[0], bestScore = -1;
    for (const s of SPAWNS) {
      let nearest = Infinity;
      for (const o of this.players.values()) {
        if (o !== p && o.alive) nearest = Math.min(nearest, Math.hypot(o.state.x - s.x, o.state.y - s.y));
      }
      const score = nearest + Math.random() * 150;
      if (score > bestScore) { bestScore = score; best = s; }
    }
    p.state = createPlayerState(best.x, best.y);
    p.state.aim = Math.atan2(1200 - best.y, 1200 - best.x);
    p.hp = MAX_HP;
    p.shield = 0;
    p.alive = true;
    p.spawnShield = SPAWN_SHIELD_TICKS;
    this.events.push({ type: EVT.SPAWN, player: p.id });
  }

  stepBullets() {
    const keep = [];
    for (const b of this.bullets) {
      if (b.spawnTick === this.tick) { keep.push(b); continue; }
      const def = SHOTS[b.kind];
      const from = b.spawnTick === this.tick - 1 ? { x: b.ox, y: b.oy } : bulletPos(b, this.tick - 1);
      const to = bulletPos(b, this.tick);
      let hitT = firstWallHit(from.x, from.y, to.x, to.y, def.radius);
      let victim = null;
      for (const p of this.players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        const t = segmentCircle(from.x, from.y, to.x, to.y, p.state.x, p.state.y, PLAYER_RADIUS + def.radius);
        if (t >= 0 && (hitT < 0 || t < hitT)) { hitT = t; victim = p; }
      }
      const expired = this.tick - b.spawnTick >= def.life;
      if (hitT < 0 && !expired) { keep.push(b); continue; }
      const t = hitT < 0 ? 1 : hitT;
      const x = from.x + (to.x - from.x) * t, y = from.y + (to.y - from.y) * t;
      if (b.kind === SHOT.ROCKET) this.explode(x, y, b.owner, victim);
      else if (victim) this.damage(victim, b.owner, x, y, def.damage);
    }
    this.bullets = keep;
  }

  damage(victim, attackerId, x, y, amount) {
    if (this.phase !== PHASE.PLAY || !victim.alive) return;
    let dmg = 0;
    if (victim.spawnShield <= 0) {
      dmg = amount;
      const absorbed = Math.min(victim.shield, dmg);
      victim.shield -= absorbed;
      victim.hp -= dmg - absorbed;
    }
    this.events.push({ type: EVT.HIT, target: victim.id, attacker: attackerId, dmg, x, y });
    if (victim.hp <= 0) {
      victim.alive = false;
      victim.hp = 0;
      victim.respawn = RESPAWN_TICKS;
      victim.deaths++;
      victim.streak = 0;
      victim.state.vx = victim.state.vy = 0;
      const killer = this.players.get(attackerId);
      if (killer && killer !== victim) { killer.score++; killer.streak++; }
      this.events.push({ type: EVT.KILL, killer: attackerId, victim: victim.id });
    }
  }

  stepPickups() {
    for (const pk of this.pickups) {
      if (!pk.active) {
        if (--pk.timer <= 0) { pk.active = true; pk.weapon = randomWeapon(); }
        continue;
      }
      for (const p of this.players.values()) {
        if (!p.alive) continue;
        if (Math.hypot(p.state.x - pk.x, p.state.y - pk.y) > PLAYER_RADIUS + PICKUP_RADIUS) continue;
        if (pk.kind === PICKUP.HEALTH && p.hp >= MAX_HP) continue;
        if (pk.kind === PICKUP.SHIELD && p.shield >= MAX_SHIELD) continue;
        if (pk.kind === PICKUP.HEALTH) p.hp = Math.min(MAX_HP, p.hp + HEALTH_AMOUNT);
        if (pk.kind === PICKUP.SHIELD) p.shield = MAX_SHIELD;
        if (pk.kind === PICKUP.OVERDRIVE) p.state.overdrive = OVERDRIVE_TICKS;
        if (pk.kind === PICKUP.WEAPON) { p.state.weapon = pk.weapon; p.state.ammo = WEAPONS[pk.weapon].ammo; p.state.fireCd = 0; }
        pk.active = false;
        pk.timer = PICKUP_RESPAWN[pk.kind];
        this.events.push({ type: EVT.PICKUP, player: p.id, index: pk.index });
        break;
      }
    }
  }

  // ---------- networking ----------
  buildSnapshot() {
    const players = [];
    for (const p of this.players.values()) {
      const s = p.state;
      players.push({
        id: p.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy, aim: s.aim,
        hp: p.hp, shield: p.shield,
        flags: (p.alive ? PFLAG.ALIVE : 0) | (p.spawnShield > 0 ? PFLAG.SPAWN_SHIELD : 0),
        dashT: s.dashT, dashCd: s.dashCd, fireCd: s.fireCd, overdrive: s.overdrive,
        respawn: p.alive ? 0 : Math.min(255, p.respawn),
        score: p.score, deaths: p.deaths, streak: p.streak, weapon: s.weapon, ammo: s.ammo,
      });
    }
    let pickupMask = 0;
    const crates = [];
    for (const pk of this.pickups) {
      if (pk.active) pickupMask |= 1 << pk.index;
      if (pk.kind === PICKUP.WEAPON) crates.push(pk.weapon);
    }
    const events = this.events.splice(0, 255);
    const timeLeft = Math.max(0, Math.ceil((this.phaseEnd - this.tick) / TICK_RATE));
    return encodeSnapshot({ tick: this.tick, phase: this.phase, timeLeft, players, bullets: this.bullets, pickupMask, crates, events });
  }

  broadcast() {
    let roster = null;
    if (this.rosterDirty) {
      this.rosterDirty = false;
      roster = encodeRoster([...this.players.values()].map((p) => ({ id: p.id, color: p.color, bot: !!p.bot, name: p.name })));
    }
    const snap = this.buildSnapshot();
    for (const p of this.players.values()) {
      if (!p.conn) continue;
      if (roster) p.conn.send(roster);
      // A client that cannot keep up gets fresh state later instead of a backlog now.
      if (p.conn.bufferedAmount > SLOW_CLIENT_BYTES) continue;
      setSnapshotAck(snap, p.lastSeq);
      p.conn.send(snap);
      this.stats.bytesOut += snap.length;
    }
  }
}
