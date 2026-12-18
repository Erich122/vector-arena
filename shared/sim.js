// Deterministic movement and projectile maths. The server runs this as the
// authority; the client runs the exact same code to predict its own ship.
import {
  DT, ARENA_W, ARENA_H, PLAYER_RADIUS, MAX_SPEED, ACCEL, DASH_SPEED, DASH_TICKS,
  DASH_COOLDOWN, MUZZLE_OFFSET, BTN, WEAPON, WEAPONS, SHOT, SHOTS, RAIL_RANGE,
} from './constants.js';
import { WALLS, segmentRect } from './map.js';

export function createPlayerState(x = 0, y = 0) {
  return { x, y, vx: 0, vy: 0, aim: 0, dashT: 0, dashCd: 0, fireCd: 0, overdrive: 0, weapon: WEAPON.BLASTER, ammo: 0 };
}

export function copyMotion(dst, src) {
  dst.x = src.x; dst.y = src.y; dst.vx = src.vx; dst.vy = src.vy; dst.aim = src.aim;
  dst.dashT = src.dashT; dst.dashCd = src.dashCd; dst.fireCd = src.fireCd; dst.overdrive = src.overdrive;
  dst.weapon = src.weapon; dst.ammo = src.ammo;
  return dst;
}

export function moveDir(buttons) {
  let mx = 0, my = 0;
  if (buttons & BTN.UP) my -= 1;
  if (buttons & BTN.DOWN) my += 1;
  if (buttons & BTN.LEFT) mx -= 1;
  if (buttons & BTN.RIGHT) mx += 1;
  if (mx && my) { mx *= Math.SQRT1_2; my *= Math.SQRT1_2; }
  return [mx, my];
}

// Advances one player by one tick. Returns the weapon fired this tick, or -1.
export function stepPlayer(p, input) {
  const b = input.buttons;
  p.aim = input.aim;
  if (p.dashCd > 0) p.dashCd--;
  if (p.fireCd > 0) p.fireCd--;
  if (p.overdrive > 0) p.overdrive--;

  const [mx, my] = moveDir(b);
  if ((b & BTN.DASH) && p.dashCd === 0) {
    const dx = mx || my ? mx : Math.cos(p.aim);
    const dy = mx || my ? my : Math.sin(p.aim);
    const len = Math.hypot(dx, dy) || 1;
    p.vx = (dx / len) * DASH_SPEED;
    p.vy = (dy / len) * DASH_SPEED;
    p.dashT = DASH_TICKS;
    p.dashCd = DASH_COOLDOWN;
  }

  if (p.dashT > 0) {
    p.dashT--;
  } else {
    const k = Math.min(1, ACCEL * DT);
    p.vx += (mx * MAX_SPEED - p.vx) * k;
    p.vy += (my * MAX_SPEED - p.vy) * k;
    if (Math.abs(p.vx) < 0.01) p.vx = 0;
    if (Math.abs(p.vy) < 0.01) p.vy = 0;
  }

  p.x += p.vx * DT;
  p.y += p.vy * DT;
  collideWalls(p, PLAYER_RADIUS);

  if ((b & BTN.FIRE) && p.fireCd === 0) {
    const w = p.weapon;
    const def = WEAPONS[w];
    p.fireCd = p.overdrive > 0 ? Math.max(2, def.cooldown >> 1) : def.cooldown;
    if (def.recoil) { // heavy weapons push you back (scatter-jumping is a feature)
      p.vx -= Math.cos(p.aim) * def.recoil;
      p.vy -= Math.sin(p.aim) * def.recoil;
    }
    if (w !== WEAPON.BLASTER && --p.ammo <= 0) { p.weapon = WEAPON.BLASTER; p.ammo = 0; }
    return w;
  }
  return -1;
}

// Projectiles produced by one trigger pull (empty for the hitscan railgun).
// Spread is fixed, not random, so client prediction matches the server exactly.
export function shotsFor(weapon, p) {
  const make = (kind, angle) => {
    const c = Math.cos(angle), s = Math.sin(angle);
    return { kind, angle, ox: p.x, oy: p.y, x0: p.x + c * MUZZLE_OFFSET, y0: p.y + s * MUZZLE_OFFSET };
  };
  if (weapon === WEAPON.SCATTER) {
    const { pellets, spread } = WEAPONS[WEAPON.SCATTER];
    return Array.from({ length: pellets }, (_, i) => make(SHOT.PELLET, p.aim + spread * (i / (pellets - 1) - 0.5)));
  }
  if (weapon === WEAPON.ROCKET) return [make(SHOT.ROCKET, p.aim)];
  if (weapon === WEAPON.RAIL) return [];
  return [make(SHOT.BOLT, p.aim)];
}

// Hitscan trace for the railgun. `targets` is an iterable of {id, x, y}.
export function railTrace(p, targets, ownerId) {
  const x2 = p.x + Math.cos(p.aim) * RAIL_RANGE, y2 = p.y + Math.sin(p.aim) * RAIL_RANGE;
  let t = firstWallHit(p.x, p.y, x2, y2);
  if (t < 0) t = 1;
  let victim = null;
  for (const o of targets) {
    if (o.id === ownerId) continue;
    const ht = segmentCircle(p.x, p.y, x2, y2, o.x, o.y, PLAYER_RADIUS + 3);
    if (ht >= 0 && ht < t) { t = ht; victim = o; }
  }
  return {
    x0: p.x + Math.cos(p.aim) * MUZZLE_OFFSET, y0: p.y + Math.sin(p.aim) * MUZZLE_OFFSET,
    x1: p.x + (x2 - p.x) * t, y1: p.y + (y2 - p.y) * t, victim,
  };
}

// Pushes a circle out of the arena edges and every wall, cancelling the
// velocity component that points into the surface so ships slide along it.
export function collideWalls(p, r) {
  for (let iter = 0; iter < 2; iter++) {
    if (p.x < r) { p.x = r; if (p.vx < 0) p.vx = 0; }
    if (p.y < r) { p.y = r; if (p.vy < 0) p.vy = 0; }
    if (p.x > ARENA_W - r) { p.x = ARENA_W - r; if (p.vx > 0) p.vx = 0; }
    if (p.y > ARENA_H - r) { p.y = ARENA_H - r; if (p.vy > 0) p.vy = 0; }
    for (const w of WALLS) {
      const cx = Math.max(w.x, Math.min(p.x, w.x + w.w));
      const cy = Math.max(w.y, Math.min(p.y, w.y + w.h));
      let dx = p.x - cx, dy = p.y - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r * r) continue;
      let nx, ny, depth;
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        nx = dx / d; ny = dy / d; depth = r - d;
      } else {
        // Centre is inside the rectangle: leave through the nearest face.
        const left = p.x - w.x, right = w.x + w.w - p.x, top = p.y - w.y, bottom = w.y + w.h - p.y;
        const m = Math.min(left, right, top, bottom);
        if (m === left) { nx = -1; ny = 0; depth = left + r; }
        else if (m === right) { nx = 1; ny = 0; depth = right + r; }
        else if (m === top) { nx = 0; ny = -1; depth = top + r; }
        else { nx = 0; ny = 1; depth = bottom + r; }
      }
      p.x += nx * depth;
      p.y += ny * depth;
      const vn = p.vx * nx + p.vy * ny;
      if (vn < 0) { p.vx -= vn * nx; p.vy -= vn * ny; }
    }
  }
}

// ---------- Projectiles ----------
// A projectile is fully described by its kind and where and when it was fired,
// so clients can draw it at any point in time from a single snapshot entry.
export function bulletPos(b, t) {
  const dist = SHOTS[b.kind].speed * DT * (t - b.spawnTick);
  return { x: b.x0 + Math.cos(b.angle) * dist, y: b.y0 + Math.sin(b.angle) * dist };
}

// First wall hit along a segment, as t in [0,1], or -1.
export function firstWallHit(x1, y1, x2, y2, pad = 4) {
  let best = -1;
  for (const w of WALLS) {
    const t = segmentRect(x1, y1, x2, y2, w, pad);
    if (t >= 0 && (best < 0 || t < best)) best = t;
  }
  if (x2 < 0 || y2 < 0 || x2 > ARENA_W || y2 > ARENA_H) {
    const t = edgeT(x1, y1, x2, y2);
    if (best < 0 || t < best) best = t;
  }
  return best;
}

function edgeT(x1, y1, x2, y2) {
  let t = 1;
  const dx = x2 - x1, dy = y2 - y1;
  if (x2 < 0) t = Math.min(t, -x1 / dx);
  if (x2 > ARENA_W) t = Math.min(t, (ARENA_W - x1) / dx);
  if (y2 < 0) t = Math.min(t, -y1 / dy);
  if (y2 > ARENA_H) t = Math.min(t, (ARENA_H - y1) / dy);
  return Math.max(0, t);
}

// Smallest t in [0,1] at which a moving point comes within r of (cx, cy), or -1.
export function segmentCircle(x1, y1, x2, y2, cx, cy, r) {
  const dx = x2 - x1, dy = y2 - y1;
  const fx = x1 - cx, fy = y1 - cy;
  const a = dx * dx + dy * dy;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  if (a < 1e-9) return -1;
  const bq = 2 * (fx * dx + fy * dy);
  const disc = bq * bq - 4 * a * c;
  if (disc < 0) return -1;
  const t = (-bq - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : -1;
}
