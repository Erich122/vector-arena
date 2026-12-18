// Bot brain. Produces the same {buttons, aim} input a human client would send,
// so bots move through the exact same simulation code as players.
import { BTN, MAX_HP, PICKUP, WEAPON, SHOT, SHOTS } from '../shared/constants.js';
import { lineOfSight, findPath, NAV, NAV_W, NAV_H, cellCenter } from '../shared/map.js';

const BOT_NAMES = ['Atlas', 'Nyx', 'Vega', 'Orion', 'Echo', 'Kairo', 'Lumen', 'Rift', 'Juno', 'Talon', 'Sable', 'Quill'];

export function botName(taken) {
  const free = BOT_NAMES.filter((n) => !taken.has(`${n} [BOT]`));
  const base = free.length ? free[Math.floor(Math.random() * free.length)] : `Unit${Math.floor(Math.random() * 99)}`;
  return `${base} [BOT]`;
}

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

function randomOpenPoint() {
  for (;;) {
    const i = Math.floor(Math.random() * NAV_W * NAV_H);
    if (!NAV[i]) return cellCenter(i);
  }
}

export class Bot {
  constructor() {
    this.target = null;
    this.targetSeen = 0;      // ticks the current target has been in sight (reaction time)
    this.goal = null;
    this.path = null;
    this.pathIdx = 0;
    this.repathIn = 0;
    this.strafe = Math.random() < 0.5 ? 1 : -1;
    this.strafeIn = 60;
    this.noise = 0;
    this.aim = 0;
    this.stuckCheck = { x: 0, y: 0, t: 0 };
    this.lastHp = MAX_HP;
    this.preferredRange = 260 + Math.random() * 140;
  }

  think(room, me) {
    const s = me.state;
    let buttons = 0;

    // --- perception ---
    if (room.tick % 6 === me.id % 6) {
      let best = null, bestD = 1000;
      for (const p of room.players.values()) {
        if (p === me || !p.alive) continue;
        const d = Math.hypot(p.state.x - s.x, p.state.y - s.y);
        if (d < bestD && lineOfSight(s.x, s.y, p.state.x, p.state.y, 2)) { best = p; bestD = d; }
      }
      if (best !== this.target) this.targetSeen = 0;
      this.target = best;
    }
    const t = this.target && this.target.alive ? this.target : null;
    if (!t) this.target = null;
    const tVisible = t && lineOfSight(s.x, s.y, t.state.x, t.state.y, 2);
    if (tVisible) this.targetSeen++; else this.targetSeen = 0;

    // --- choose where to go ---
    let goal = null;
    const health = me.hp < 45 ? this.nearestPickup(room, s, (k) => k === PICKUP.HEALTH, 1400) : null;
    if (health) goal = health;
    else if (t && !tVisible) goal = { x: t.state.x, y: t.state.y };
    else if (!t) {
      goal = this.nearestPickup(room, s, (k) => k !== PICKUP.HEALTH || me.hp < MAX_HP, 650);
      if (!goal) {
        if (!this.goal || this.goal.wander !== true || Math.hypot(this.goal.x - s.x, this.goal.y - s.y) < 60) {
          this.goal = { ...randomOpenPoint(), wander: true };
        }
        goal = this.goal;
      }
    }

    let dx = 0, dy = 0;
    if (goal) {
      if (!this.goal || this.goal !== goal && Math.hypot(this.goal.x - goal.x, this.goal.y - goal.y) > 80) {
        this.goal = goal; this.repathIn = 0;
      }
      [dx, dy] = this.follow(s);
    } else if (t) {
      // In combat: circle-strafe while holding a preferred distance.
      const ex = t.state.x - s.x, ey = t.state.y - s.y;
      const d = Math.hypot(ex, ey) || 1;
      const radial = Math.max(-1, Math.min(1, (d - this.preferredRange) / 120));
      dx = (ex / d) * radial + (-ey / d) * this.strafe;
      dy = (ey / d) * radial + (ex / d) * this.strafe;
      if (--this.strafeIn <= 0) { this.strafe *= -1; this.strafeIn = 40 + Math.random() * 80; }
      if (!lineOfSight(s.x, s.y, s.x + dx * 50, s.y + dy * 50, 20)) this.strafe *= -1;
    }

    const len = Math.hypot(dx, dy);
    if (len > 0.1) {
      dx /= len; dy /= len;
      if (dx > 0.38) buttons |= BTN.RIGHT;
      if (dx < -0.38) buttons |= BTN.LEFT;
      if (dy > 0.38) buttons |= BTN.DOWN;
      if (dy < -0.38) buttons |= BTN.UP;
    }

    // --- stuck recovery ---
    if (++this.stuckCheck.t >= 60) {
      if (buttons && Math.hypot(s.x - this.stuckCheck.x, s.y - this.stuckCheck.y) < 20) {
        this.goal = { ...randomOpenPoint(), wander: true }; this.repathIn = 0;
      }
      this.stuckCheck = { x: s.x, y: s.y, t: 0 };
    }

    // --- aiming and shooting ---
    let desired = this.aim;
    if (tVisible) {
      const d = Math.hypot(t.state.x - s.x, t.state.y - s.y);
      const w = s.weapon;
      const shot = w === WEAPON.SCATTER ? SHOT.PELLET : w === WEAPON.ROCKET ? SHOT.ROCKET : SHOT.BOLT;
      const lead = w === WEAPON.RAIL ? 0 : d / SHOTS[shot].speed;
      const ax = t.state.x + t.state.vx * lead, ay = t.state.y + t.state.vy * lead;
      this.noise = Math.max(-0.14, Math.min(0.14, this.noise + (Math.random() - 0.5) * 0.05));
      desired = Math.atan2(ay - s.y, ax - s.x) + this.noise * (w === WEAPON.RAIL ? 0.4 : 1);
      const err = Math.abs(angleDiff(desired, this.aim));
      const ok = w === WEAPON.SCATTER ? d < 380 && err < 0.3
        : w === WEAPON.RAIL ? d < 1600 && err < 0.06
        : w === WEAPON.ROCKET ? d < 900 && d > 150 && err < 0.15
        : d < 820 && err < 0.2;
      if (this.targetSeen > 14 && ok) buttons |= BTN.FIRE;
    } else if (len > 0.1) {
      desired = Math.atan2(dy, dx);
    }
    const turn = angleDiff(desired, this.aim);
    this.aim += Math.max(-0.16, Math.min(0.16, turn));

    // Dash out of trouble when taking damage.
    if (me.hp < this.lastHp && s.dashCd === 0 && Math.random() < 0.25) buttons |= BTN.DASH;
    this.lastHp = me.hp;

    return { buttons, aim: this.aim };
  }

  nearestPickup(room, s, accept, maxDist) {
    let best = null, bestD = maxDist;
    for (const p of room.pickups) {
      if (!p.active || !accept(p.kind)) continue;
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d < bestD) { best = p; bestD = d; }
    }
    return best ? { x: best.x, y: best.y } : null;
  }

  // Returns a unit direction towards the current goal, following an A* path
  // and skipping ahead to any waypoint that is already in direct view.
  follow(s) {
    if (--this.repathIn <= 0 || !this.path) {
      this.path = findPath(s.x, s.y, this.goal.x, this.goal.y) || [this.goal];
      this.pathIdx = 0;
      this.repathIn = 30;
    }
    const path = this.path;
    for (let k = Math.min(path.length - 1, this.pathIdx + 5); k > this.pathIdx; k--) {
      if (lineOfSight(s.x, s.y, path[k].x, path[k].y, 20)) { this.pathIdx = k; break; }
    }
    let wp = path[this.pathIdx];
    if (Math.hypot(wp.x - s.x, wp.y - s.y) < 26 && this.pathIdx < path.length - 1) wp = path[++this.pathIdx];
    const dx = wp.x - s.x, dy = wp.y - s.y;
    const d = Math.hypot(dx, dy);
    return d < 4 ? [0, 0] : [dx / d, dy / d];
  }
}
