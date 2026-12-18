// One match: players, bots, bullets and pickups, simulated at a fixed tick.
import {
  MAX_HP, MAX_SHIELD, RESPAWN_TICKS, SPAWN_SHIELD_TICKS, OVERDRIVE_TICKS, BULLET_LIFE,
  BULLET_DAMAGE, PLAYER_RADIUS, BULLET_RADIUS, PICKUP_RADIUS, PICKUP, PICKUP_RESPAWN,
  HEALTH_AMOUNT, MIN_COMBATANTS, MAX_HUMANS_PER_ROOM, SNAPSHOT_EVERY, COLORS, NAME_MAX,
} from '../shared/constants.js';
import { SPAWNS, PICKUPS } from '../shared/map.js';
import { createPlayerState, stepPlayer, createBullet, bulletPos, firstWallHit, segmentCircle } from '../shared/sim.js';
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

export class Room {
  constructor(code, { isPublic = false, minCombatants = MIN_COMBATANTS } = {}) {
    this.code = code;
    this.isPublic = isPublic;
    this.minCombatants = minCombatants;
    this.tick = 0;
    this.players = new Map();
    this.nextId = 1;
    this.bullets = [];
    this.nextBulletId = 1;
    this.events = [];
    this.pickups = PICKUPS.map((p, index) => ({ ...p, index, active: true, timer: 0 }));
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

  applyInput(p, input) {
    if (stepPlayer(p.state, input)) {
      const b = createBullet(this.nextBulletId, p.id, p.state, this.tick);
      this.nextBulletId = (this.nextBulletId % 65535) + 1;
      this.bullets.push(b);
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
      const from = b.spawnTick === this.tick - 1 ? { x: b.ox, y: b.oy } : bulletPos(b, this.tick - 1);
      const to = bulletPos(b, this.tick);
      let hitT = firstWallHit(from.x, from.y, to.x, to.y);
      let victim = null;
      for (const p of this.players.values()) {
        if (!p.alive || p.id === b.owner) continue;
        const t = segmentCircle(from.x, from.y, to.x, to.y, p.state.x, p.state.y, PLAYER_RADIUS + BULLET_RADIUS);
        if (t >= 0 && (hitT < 0 || t < hitT)) { hitT = t; victim = p; }
      }
      if (victim) {
        this.damage(victim, b.owner, from.x + (to.x - from.x) * hitT, from.y + (to.y - from.y) * hitT);
      } else if (hitT < 0 && this.tick - b.spawnTick < BULLET_LIFE) {
        keep.push(b);
      }
    }
    this.bullets = keep;
  }

  damage(victim, attackerId, x, y) {
    let dmg = 0;
    if (victim.spawnShield <= 0) {
      dmg = BULLET_DAMAGE;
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
      if (killer) { killer.score++; killer.streak++; }
      this.events.push({ type: EVT.KILL, killer: attackerId, victim: victim.id });
    }
  }

  stepPickups() {
    for (const pk of this.pickups) {
      if (!pk.active) {
        if (--pk.timer <= 0) pk.active = true;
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
        score: p.score, deaths: p.deaths, streak: p.streak,
      });
    }
    let pickupMask = 0;
    for (const pk of this.pickups) if (pk.active) pickupMask |= 1 << pk.index;
    const events = this.events.splice(0, 255);
    return encodeSnapshot({ tick: this.tick, players, bullets: this.bullets, pickupMask, events });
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
