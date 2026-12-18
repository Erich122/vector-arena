// Canvas 2D renderer: neon arena, ships, projectiles, particles, bloom and
// screen effects. Everything is procedural; there are no image assets.
import { ARENA_W, ARENA_H, PLAYER_RADIUS, PICKUP, MAX_SHIELD, PICKUP_RADIUS, SHOT, WEAPON, WEAPONS } from '/shared/constants.js';
import { WALLS } from '/shared/map.js';

const WALL_PATH = (() => {
  const p = new Path2D();
  for (const w of WALLS) p.rect(w.x, w.y, w.w, w.h);
  return p;
})();
// Slightly inset fill drawn over the outlines hides seams where rectangles overlap.
const WALL_FILL = (() => {
  const p = new Path2D();
  for (const w of WALLS) p.rect(w.x + 1.5, w.y + 1.5, w.w - 3, w.h - 3);
  return p;
})();

const SHIP = [[22, 0], [-14, -14], [-7, 0], [-14, 14]];
export const PICKUP_COLORS = { [PICKUP.HEALTH]: '#5dff8f', [PICKUP.SHIELD]: '#6fd3ff', [PICKUP.OVERDRIVE]: '#ffa53d' };

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function makeStars() {
  const layers = [];
  for (const [count, size, alpha, parallax] of [[160, 1, 0.35, 0.15], [90, 1.6, 0.55, 0.3], [40, 2.2, 0.8, 0.5]]) {
    const stars = [];
    for (let i = 0; i < count; i++) stars.push({ x: Math.random() * 2048, y: Math.random() * 2048, tw: Math.random() * 6 });
    layers.push({ stars, size, alpha, parallax });
  }
  return layers;
}

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.glows = new Map();
    this.particles = [];
    this.texts = [];
    this.rings = [];
    this.shards = [];
    this.beams = [];
    this.flashes = [];
    this.dirs = [];
    this.shipFlash = new Map();
    this.stars = makeStars();
    this.shakeAmt = 0;
    this.hurt = 0;
    this.hitFlash = 0;
    this.recoil = 0;
    this.cam = { x: ARENA_W / 2, y: ARENA_H / 2 };
    this.bloom = 'filter' in this.ctx;
    this.bloomCanvas = document.createElement('canvas');
    this.bloomCtx = this.bloomCanvas.getContext('2d');
    this.resize();
  }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.bloomCanvas.width = Math.max(1, Math.round(this.canvas.width / 4));
    this.bloomCanvas.height = Math.max(1, Math.round(this.canvas.height / 4));
    this.scale = Math.min(1.3, Math.max(0.5, Math.max(this.w, this.h) / 1700));
  }

  glow(color) {
    let c = this.glows.get(color);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    const [r, gg, b] = hexToRgb(color);
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, `rgba(${r},${gg},${b},1)`);
    grad.addColorStop(0.25, `rgba(${r},${gg},${b},0.45)`);
    grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.glows.set(color, c);
    return c;
  }

  screenToWorld(sx, sy) {
    return { x: (sx - this.w / 2) / this.scale + this.cam.x, y: (sy - this.h / 2) / this.scale + this.cam.y };
  }

  // ---------- effects ----------
  shake(a) { this.shakeAmt = Math.min(22, this.shakeAmt + a); }

  spark(x, y, color, n = 8, speed = 260) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, s = speed * (0.3 + Math.random());
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.3 + Math.random() * 0.25, max: 0.55, color, size: 2 + Math.random() * 2, drag: 4 });
    }
  }

  explosion(x, y, color) {
    this.spark(x, y, color, 36, 520);
    this.spark(x, y, '#ffffff', 12, 300);
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2, s = 60 + Math.random() * 120;
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.9 + Math.random() * 0.5, max: 1.4, color, size: 9 + Math.random() * 8, drag: 2, soft: true });
    }
    this.rings.push({ x, y, r: 10, max: 140, life: 0.45, total: 0.45, color, width: 4 });
  }

  blast(x, y, color) { // rocket explosion
    this.spark(x, y, '#ffb347', 40, 620);
    this.spark(x, y, '#ffffff', 16, 380);
    this.spark(x, y, color, 16, 420);
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2, s = 40 + Math.random() * 160;
      this.particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.7 + Math.random() * 0.6, max: 1.3, color: i % 2 ? '#ff7a2f' : '#ffd36b', size: 12 + Math.random() * 10, drag: 3, soft: true });
    }
    this.rings.push({ x, y, r: 20, max: 150, life: 0.35, total: 0.35, color: '#ffd36b', width: 6 });
    this.flashes.push({ x, y, size: 260, life: 0.12, total: 0.12, color: '#ffb347' });
  }

  shatter(x, y, aim, color, vx = 0, vy = 0) {
    const c = Math.cos(aim), s = Math.sin(aim);
    const pts = SHIP.map(([px, py]) => [x + px * c - py * s, y + px * s + py * c]);
    for (let i = 0; i < pts.length; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length];
      const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
      const a = Math.atan2(my - y, mx - x) + (Math.random() - 0.5) * 0.6;
      const sp = 160 + Math.random() * 220;
      this.shards.push({
        x: mx, y: my, hx: (x2 - x1) / 2, hy: (y2 - y1) / 2, rot: 0, vrot: (Math.random() - 0.5) * 14,
        vx: Math.cos(a) * sp + vx * 0.4, vy: Math.sin(a) * sp + vy * 0.4, life: 1.4, max: 1.4, color,
      });
    }
  }

  beam(x0, y0, x1, y1, color) {
    this.beams.push({ x0, y0, x1, y1, color, life: 0.45, total: 0.45 });
    const len = Math.hypot(x1 - x0, y1 - y0);
    for (let d = 0; d < len; d += 34) {
      const t = d / len;
      this.particles.push({
        x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, vx: (Math.random() - 0.5) * 70, vy: (Math.random() - 0.5) * 70,
        life: 0.5 + Math.random() * 0.4, max: 0.9, color, size: 3, drag: 2, soft: true,
      });
    }
    this.spark(x1, y1, '#ffffff', 10, 320);
  }

  muzzle(x, y, color, size = 46) { this.flashes.push({ x, y, size, life: 0.07, total: 0.07, color }); }

  flashShip(id) { this.shipFlash.set(id, 0.12); }

  damageFrom(angle) { this.dirs.push({ angle, life: 0.9 }); }

  trail(x, y, angle, color, strong) {
    const a = angle + Math.PI + (Math.random() - 0.5) * 0.5;
    const s = strong ? 260 : 90;
    this.particles.push({
      x: x - Math.cos(angle) * 12, y: y - Math.sin(angle) * 12,
      vx: Math.cos(a) * s, vy: Math.sin(a) * s,
      life: strong ? 0.35 : 0.25, max: 0.35, color, size: strong ? 4 : 2.5, drag: 5, soft: true,
    });
  }

  damageText(x, y, text, color, big = false) {
    this.texts.push({ x: x + (Math.random() - 0.5) * 20, y: y - 20, text, color, life: big ? 1.1 : 0.8, big });
  }

  update(dt) {
    for (const p of this.particles) {
      p.life -= dt;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k; p.vy *= k;
      p.x += p.vx * dt; p.y += p.vy * dt;
    }
    this.particles = this.particles.filter((p) => p.life > 0);
    if (this.particles.length > 2200) this.particles.splice(0, this.particles.length - 2200);
    for (const t of this.texts) { t.life -= dt; t.y -= 40 * dt; }
    this.texts = this.texts.filter((t) => t.life > 0);
    for (const r of this.rings) { r.life -= dt; r.r += (r.max - r.r) * Math.min(1, dt * 9); }
    this.rings = this.rings.filter((r) => r.life > 0);
    for (const s of this.shards) {
      s.life -= dt;
      const k = Math.exp(-1.6 * dt);
      s.vx *= k; s.vy *= k;
      s.x += s.vx * dt; s.y += s.vy * dt; s.rot += s.vrot * dt;
    }
    this.shards = this.shards.filter((s) => s.life > 0);
    for (const b of this.beams) b.life -= dt;
    this.beams = this.beams.filter((b) => b.life > 0);
    for (const f of this.flashes) f.life -= dt;
    this.flashes = this.flashes.filter((f) => f.life > 0);
    for (const d of this.dirs) d.life -= dt;
    this.dirs = this.dirs.filter((d) => d.life > 0);
    for (const [id, t] of this.shipFlash) { if (t - dt <= 0) this.shipFlash.delete(id); else this.shipFlash.set(id, t - dt); }
    this.shakeAmt *= Math.exp(-dt * 9);
    this.hurt = Math.max(0, this.hurt - dt * 2.2);
    this.hitFlash = Math.max(0, this.hitFlash - dt);
    this.recoil = Math.max(0, this.recoil - dt * 6);
  }

  // ---------- frame ----------
  draw(f) {
    const { ctx, dpr, scale } = this;
    // Follow the target but never show more than a strip of void past the arena edge.
    const margin = 160, hw = this.w / 2 / scale, hh = this.h / 2 / scale;
    const clamp = (v, half, size) => (half * 2 >= size + margin * 2 ? size / 2 : Math.min(size - half + margin, Math.max(half - margin, v)));
    const tx = clamp(f.cam.x, hw, ARENA_W), ty = clamp(f.cam.y, hh, ARENA_H);
    this.cam.x += (tx - this.cam.x) * Math.min(1, f.dt * 12);
    this.cam.y += (ty - this.cam.y) * Math.min(1, f.dt * 12);
    if (f.snapCamera) { this.cam.x = tx; this.cam.y = ty; }
    const sx = (Math.random() - 0.5) * this.shakeAmt, sy = (Math.random() - 0.5) * this.shakeAmt;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#03040a';
    ctx.fillRect(0, 0, this.w, this.h);
    this.drawStars(f.time);

    ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * (this.w / 2 - this.cam.x * scale + sx), dpr * (this.h / 2 - this.cam.y * scale + sy));
    const view = {
      x0: this.cam.x - this.w / 2 / scale - 40, x1: this.cam.x + this.w / 2 / scale + 40,
      y0: this.cam.y - this.h / 2 / scale - 40, y1: this.cam.y + this.h / 2 / scale + 40,
    };

    this.drawGrid(view, f.time);
    this.drawWalls();
    this.drawPickups(f.pickups, f.time);

    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.particles) {
      const a = Math.max(0, p.life / p.max);
      ctx.globalAlpha = p.soft ? a * 0.35 : a;
      const s = p.size * (p.soft ? 3 : 2.2);
      ctx.drawImage(this.glow(p.color), p.x - s, p.y - s, s * 2, s * 2);
    }
    for (const b of f.bullets) this.drawBullet(b);
    for (const r of this.rings) {
      ctx.globalAlpha = r.life / r.total;
      ctx.strokeStyle = r.color;
      ctx.lineWidth = r.width || 4;
      ctx.beginPath();
      ctx.arc(r.x, r.y, r.r, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (const b of this.beams) {
      const a = b.life / b.total;
      ctx.lineCap = 'round';
      ctx.globalAlpha = a * 0.25;
      ctx.strokeStyle = b.color;
      ctx.lineWidth = 34 * a + 8;
      ctx.beginPath(); ctx.moveTo(b.x0, b.y0); ctx.lineTo(b.x1, b.y1); ctx.stroke();
      ctx.globalAlpha = a * 0.6;
      ctx.lineWidth = 14 * a + 3;
      ctx.stroke();
      ctx.globalAlpha = a;
      ctx.lineWidth = 6 * a + 1.5;
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 3 * a + 0.5;
      ctx.stroke();
      ctx.lineCap = 'butt';
    }
    for (const fl of this.flashes) {
      ctx.globalAlpha = fl.life / fl.total;
      ctx.drawImage(this.glow(fl.color), fl.x - fl.size / 2, fl.y - fl.size / 2, fl.size, fl.size);
    }
    for (const s of this.shards) {
      const a = s.life / s.max;
      ctx.globalAlpha = a;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 3;
      const c = Math.cos(s.rot), n = Math.sin(s.rot);
      const ex = s.hx * c - s.hy * n, ey = s.hx * n + s.hy * c;
      ctx.beginPath(); ctx.moveTo(s.x - ex, s.y - ey); ctx.lineTo(s.x + ex, s.y + ey); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    for (const s of f.ships) if (s.alive) this.drawShip(s, f.time);
    if (f.ghosts) this.drawGhosts(f.ghosts);

    ctx.textAlign = 'center';
    for (const t of this.texts) {
      ctx.font = t.big ? '800 26px "Segoe UI", system-ui, sans-serif' : 'bold 18px "Segoe UI", system-ui, sans-serif';
      ctx.globalAlpha = Math.min(1, t.life * 2);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, t.x, t.y);
    }
    ctx.globalAlpha = 1;

    // ---------- bloom: blurred, high-contrast copy added back on top ----------
    if (this.bloom && f.bloom !== false) {
      const b = this.bloomCtx;
      b.globalCompositeOperation = 'copy';
      b.filter = 'contrast(1.7) brightness(0.9) blur(3px)';
      b.drawImage(this.canvas, 0, 0, this.bloomCanvas.width, this.bloomCanvas.height);
      b.filter = 'none';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.55;
      ctx.drawImage(this.bloomCanvas, 0, 0, this.canvas.width, this.canvas.height);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    // ---------- screen space ----------
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (this.hurt > 0) {
      const g = ctx.createRadialGradient(this.w / 2, this.h / 2, Math.min(this.w, this.h) * 0.3, this.w / 2, this.h / 2, Math.max(this.w, this.h) * 0.7);
      g.addColorStop(0, 'rgba(255,40,60,0)');
      g.addColorStop(1, `rgba(255,40,60,${0.45 * this.hurt})`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, this.w, this.h);
    }
    if (f.me) this.drawDamageDirs(f.me);
    if (f.mouse && f.showCrosshair) this.drawCrosshair(f.mouse.x, f.mouse.y);
  }

  drawStars(time) {
    const { ctx } = this;
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = '#cfd8ff';
    for (const layer of this.stars) {
      const ox = -this.cam.x * layer.parallax, oy = -this.cam.y * layer.parallax;
      for (const s of layer.stars) {
        const x = ((s.x + ox) % 2048 + 2048) % 2048, y = ((s.y + oy) % 2048 + 2048) % 2048;
        ctx.globalAlpha = layer.alpha * (0.6 + 0.4 * Math.sin(time * 1.5 + s.tw));
        for (let tx = x; tx < this.w; tx += 2048) for (let ty = y; ty < this.h; ty += 2048) ctx.fillRect(tx, ty, layer.size, layer.size);
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  drawGrid(v, time) {
    const { ctx } = this;
    const step = 80;
    const x0 = Math.max(0, Math.floor(v.x0 / step) * step), x1 = Math.min(ARENA_W, v.x1);
    const y0 = Math.max(0, Math.floor(v.y0 / step) * step), y1 = Math.min(ARENA_H, v.y1);
    ctx.fillStyle = 'rgba(7,9,20,0.86)';
    ctx.fillRect(0, 0, ARENA_W, ARENA_H);
    ctx.lineWidth = 1;
    for (let pass = 0; pass < 2; pass++) {
      ctx.strokeStyle = pass ? 'rgba(90,130,255,0.13)' : 'rgba(90,130,255,0.05)';
      ctx.beginPath();
      for (let x = x0; x <= x1; x += step) {
        if ((x % (step * 5) === 0) !== !!pass) continue;
        ctx.moveTo(x, Math.max(0, v.y0)); ctx.lineTo(x, Math.min(ARENA_H, v.y1));
      }
      for (let y = y0; y <= y1; y += step) {
        if ((y % (step * 5) === 0) !== !!pass) continue;
        ctx.moveTo(Math.max(0, v.x0), y); ctx.lineTo(Math.min(ARENA_W, v.x1), y);
      }
      ctx.stroke();
    }
    const pulse = 0.65 + Math.sin(time * 2) * 0.15;
    ctx.strokeStyle = `rgba(255,61,187,${0.18 * pulse})`;
    ctx.lineWidth = 16;
    ctx.strokeRect(0, 0, ARENA_W, ARENA_H);
    ctx.strokeStyle = `rgba(255,61,187,${pulse})`;
    ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, ARENA_W, ARENA_H);
  }

  drawWalls() {
    const { ctx } = this;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(56,249,255,0.10)';
    ctx.lineWidth = 14;
    ctx.stroke(WALL_PATH);
    ctx.strokeStyle = 'rgba(56,249,255,0.22)';
    ctx.lineWidth = 6;
    ctx.stroke(WALL_PATH);
    ctx.strokeStyle = 'rgba(150,252,255,0.95)';
    ctx.lineWidth = 2;
    ctx.stroke(WALL_PATH);
    ctx.fillStyle = '#0c1022';
    ctx.fill(WALL_FILL);
  }

  drawBullet(b) {
    const { ctx } = this;
    ctx.globalAlpha = 1;
    if (b.kind === SHOT.ROCKET) {
      ctx.drawImage(this.glow('#ff8a3d'), b.x - 30, b.y - 30, 60, 60);
      const c = Math.cos(b.angle), s = Math.sin(b.angle);
      ctx.strokeStyle = '#ffe3b0';
      ctx.lineWidth = 7;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(b.x - c * 8, b.y - s * 8); ctx.lineTo(b.x + c * 8, b.y + s * 8); ctx.stroke();
      ctx.lineCap = 'butt';
      if (Math.random() < 0.9) this.trail(b.x, b.y, b.angle, Math.random() < 0.5 ? '#ff7a2f' : '#ffd36b', true);
      return;
    }
    if (b.kind === SHOT.PELLET) {
      ctx.drawImage(this.glow(b.color), b.x - 9, b.y - 9, 18, 18);
      ctx.fillStyle = '#fff';
      ctx.fillRect(b.x - 1.5, b.y - 1.5, 3, 3);
      return;
    }
    ctx.drawImage(this.glow(b.color), b.x - 14, b.y - 14, 28, 28);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(b.x, b.y);
    ctx.lineTo(b.x - Math.cos(b.angle) * 14, b.y - Math.sin(b.angle) * 14);
    ctx.stroke();
  }

  drawPickups(pickups, time) {
    const { ctx } = this;
    for (const p of pickups) {
      const color = p.kind === PICKUP.WEAPON ? WEAPONS[p.weapon]?.color || '#fff' : PICKUP_COLORS[p.kind];
      if (!p.active) {
        ctx.globalAlpha = 0.25;
        ctx.setLineDash([4, 6]);
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, PICKUP_RADIUS, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        continue;
      }
      const bob = Math.sin(time * 3 + p.x) * 3;
      const y = p.y + bob;
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.55 + Math.sin(time * 4 + p.y) * 0.15;
      ctx.drawImage(this.glow(color), p.x - 46, y - 46, 92, 92);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.save();
      ctx.translate(p.x, y);
      ctx.rotate(time * (p.kind === PICKUP.WEAPON ? -1.4 : 0.8));
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      const sides = p.kind === PICKUP.WEAPON ? 4 : 6;
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        ctx.lineTo(Math.cos(a) * (PICKUP_RADIUS + 2), Math.sin(a) * (PICKUP_RADIUS + 2));
      }
      ctx.closePath();
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      if (p.kind === PICKUP.HEALTH) {
        ctx.moveTo(p.x - 8, y); ctx.lineTo(p.x + 8, y);
        ctx.moveTo(p.x, y - 8); ctx.lineTo(p.x, y + 8);
        ctx.stroke();
      } else if (p.kind === PICKUP.SHIELD) {
        ctx.moveTo(p.x, y - 10); ctx.lineTo(p.x + 8, y - 5); ctx.lineTo(p.x + 6, y + 5);
        ctx.lineTo(p.x, y + 10); ctx.lineTo(p.x - 6, y + 5); ctx.lineTo(p.x - 8, y - 5);
        ctx.closePath();
        ctx.lineWidth = 2.5;
        ctx.stroke();
      } else if (p.kind === PICKUP.OVERDRIVE) {
        ctx.moveTo(p.x + 3, y - 11); ctx.lineTo(p.x - 6, y + 2); ctx.lineTo(p.x, y + 2);
        ctx.lineTo(p.x - 3, y + 11); ctx.lineTo(p.x + 6, y - 2); ctx.lineTo(p.x, y - 2);
        ctx.closePath();
        ctx.fill();
      } else {
        this.weaponIcon(p.weapon, p.x, y, color);
      }
      ctx.lineCap = 'butt';
      if (p.kind === PICKUP.WEAPON) {
        ctx.font = '700 10px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.fillText(WEAPONS[p.weapon]?.name || '', p.x, y + PICKUP_RADIUS + 16);
        ctx.globalAlpha = 1;
      }
    }
  }

  weaponIcon(w, x, y, color) {
    const { ctx } = this;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    if (w === WEAPON.SCATTER) {
      for (const a of [-0.45, -0.15, 0.15, 0.45]) { ctx.moveTo(x - 8, y); ctx.lineTo(x - 8 + Math.cos(a) * 18, y + Math.sin(a) * 18); }
      ctx.stroke();
    } else if (w === WEAPON.RAIL) {
      ctx.moveTo(x - 11, y); ctx.lineTo(x + 11, y); ctx.stroke();
      for (const dx of [-6, 0, 6]) { ctx.beginPath(); ctx.ellipse(x + dx, y, 2, 6, 0, 0, Math.PI * 2); ctx.stroke(); }
    } else if (w === WEAPON.ROCKET) {
      ctx.moveTo(x + 11, y); ctx.lineTo(x + 3, y - 5); ctx.lineTo(x - 9, y - 5); ctx.lineTo(x - 9, y + 5); ctx.lineTo(x + 3, y + 5);
      ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(x - 9, y - 5); ctx.lineTo(x - 13, y - 9); ctx.moveTo(x - 9, y + 5); ctx.lineTo(x - 13, y + 9); ctx.stroke();
    }
  }

  drawShip(s, time) {
    const { ctx } = this;
    const flash = this.shipFlash.get(s.id) || 0;
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = 0.55;
    ctx.drawImage(this.glow(s.color), s.x - 48, s.y - 48, 96, 96);
    if (s.overdrive) {
      ctx.globalAlpha = 0.35 + Math.random() * 0.2;
      ctx.drawImage(this.glow('#ffa53d'), s.x - 60, s.y - 60, 120, 120);
    }
    if (flash) {
      ctx.globalAlpha = Math.min(1, flash * 6);
      ctx.drawImage(this.glow('#ffffff'), s.x - 40, s.y - 40, 80, 80);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.rotate(s.aim);
    ctx.beginPath();
    SHIP.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.fillStyle = flash ? 'rgba(255,255,255,0.9)' : 'rgba(4,6,14,0.85)';
    ctx.fill();
    ctx.strokeStyle = flash ? '#ffffff' : s.color;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.stroke();
    if (s.weapon) { // weapon barrel in the weapon's colour
      ctx.strokeStyle = WEAPONS[s.weapon].color;
      ctx.lineWidth = s.weapon === WEAPON.ROCKET ? 6 : 3.5;
      ctx.beginPath(); ctx.moveTo(6, 0); ctx.lineTo(s.weapon === WEAPON.RAIL ? 32 : 26, 0); ctx.stroke();
    }
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(2, 0, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    if (s.spawnShield) {
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(time * 3);
      ctx.setLineDash([10, 8]);
      ctx.strokeStyle = `rgba(255,255,255,${0.5 + Math.sin(time * 12) * 0.3})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, PLAYER_RADIUS + 12, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    if (s.shield > 0) {
      ctx.strokeStyle = `rgba(111,211,255,${0.25 + 0.6 * (s.shield / MAX_SHIELD)})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + Math.PI / 6;
        ctx.lineTo(s.x + Math.cos(a) * (PLAYER_RADIUS + 9), s.y + Math.sin(a) * (PLAYER_RADIUS + 9));
      }
      ctx.closePath();
      ctx.stroke();
    }

    if (!s.isMe) {
      const w = 44, y = s.y - PLAYER_RADIUS - 16;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fillRect(s.x - w / 2 - 1, y - 1, w + 2, 6);
      ctx.fillStyle = s.hp > 35 ? s.color : '#ff4d4d';
      ctx.fillRect(s.x - w / 2, y, (w * s.hp) / 100, 4);
      if (s.shield > 0) {
        ctx.fillStyle = '#6fd3ff';
        ctx.fillRect(s.x - w / 2, y + 5, (w * s.shield) / MAX_SHIELD, 2);
      }
      ctx.font = '600 13px "Segoe UI", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(230,240,255,0.85)';
      ctx.fillText(s.name, s.x, y - 6);
    }
  }

  drawGhosts(ghosts) {
    const { ctx } = this;
    ctx.lineWidth = 1.5;
    for (const g of ghosts) {
      ctx.strokeStyle = g.color;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.arc(g.x, g.y, PLAYER_RADIUS, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = '11px monospace';
      ctx.fillStyle = g.color;
      ctx.textAlign = 'center';
      ctx.fillText(g.label, g.x, g.y + PLAYER_RADIUS + 14);
    }
  }

  // Red arcs around the player pointing at whoever hit them.
  drawDamageDirs(me) {
    const { ctx } = this;
    const cx = (me.x - this.cam.x) * this.scale + this.w / 2;
    const cy = (me.y - this.cam.y) * this.scale + this.h / 2;
    ctx.lineCap = 'round';
    ctx.lineWidth = 6;
    for (const d of this.dirs) {
      ctx.strokeStyle = `rgba(255,60,80,${Math.min(1, d.life * 1.6)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 80 * this.scale + 30, d.angle - 0.32, d.angle + 0.32);
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  }

  drawCrosshair(x, y) {
    const { ctx } = this;
    const gap = 7 + this.recoil * 8;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - gap - 7, y); ctx.lineTo(x - gap, y);
    ctx.moveTo(x + gap, y); ctx.lineTo(x + gap + 7, y);
    ctx.moveTo(x, y - gap - 7); ctx.lineTo(x, y - gap);
    ctx.moveTo(x, y + gap); ctx.lineTo(x, y + gap + 7);
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.fillRect(x - 1, y - 1, 2, 2);
    if (this.hitFlash > 0) {
      ctx.strokeStyle = `rgba(255,80,120,${this.hitFlash * 6})`;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(x - 14, y - 14); ctx.lineTo(x - 6, y - 6);
      ctx.moveTo(x + 14, y - 14); ctx.lineTo(x + 6, y - 6);
      ctx.moveTo(x - 14, y + 14); ctx.lineTo(x - 6, y + 6);
      ctx.moveTo(x + 14, y + 14); ctx.lineTo(x + 6, y + 6);
      ctx.stroke();
    }
  }

  drawMinimap(mctx, size, ships, pickups) {
    const k = size / ARENA_W;
    mctx.setTransform(1, 0, 0, 1, 0, 0);
    mctx.clearRect(0, 0, size, size);
    mctx.fillStyle = 'rgba(6,8,18,0.92)';
    mctx.fillRect(0, 0, size, size);
    mctx.setTransform(k, 0, 0, k, 0, 0);
    mctx.fillStyle = 'rgba(56,249,255,0.45)';
    mctx.fill(WALL_PATH);
    for (const p of pickups) {
      if (!p.active) continue;
      mctx.fillStyle = p.kind === PICKUP.WEAPON ? WEAPONS[p.weapon]?.color || '#fff' : PICKUP_COLORS[p.kind];
      mctx.fillRect(p.x - 18, p.y - 18, 36, 36);
    }
    for (const s of ships) {
      if (!s.alive) continue;
      mctx.fillStyle = s.color;
      mctx.beginPath();
      mctx.arc(s.x, s.y, s.isMe ? 55 : 40, 0, Math.PI * 2);
      mctx.fill();
      if (s.isMe) {
        mctx.strokeStyle = '#fff';
        mctx.lineWidth = 16;
        mctx.stroke();
      }
    }
  }
}
