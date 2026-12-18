import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BTN, MAX_SPEED, PLAYER_RADIUS, FIRE_COOLDOWN, DASH_COOLDOWN, TICK_RATE } from '../shared/constants.js';
import { createPlayerState, stepPlayer, segmentCircle, firstWallHit } from '../shared/sim.js';
import { WALLS } from '../shared/map.js';

const run = (p, buttons, ticks, aim = 0) => {
  let shots = 0;
  for (let i = 0; i < ticks; i++) if (stepPlayer(p, { buttons, aim })) shots++;
  return shots;
};

test('acceleration converges to max speed and diagonal is not faster', () => {
  const p = createPlayerState(1200, 150);
  run(p, BTN.RIGHT, 60);
  assert.ok(Math.abs(p.vx - MAX_SPEED) < 1, `vx=${p.vx}`);
  const q = createPlayerState(150, 1200);
  run(q, BTN.RIGHT | BTN.DOWN, 40);
  assert.ok(Math.hypot(q.vx, q.vy) <= MAX_SPEED + 1e-6);
});

test('ships never end up inside walls or outside the arena', () => {
  for (const dir of [BTN.UP, BTN.DOWN, BTN.LEFT, BTN.RIGHT, BTN.UP | BTN.LEFT, BTN.DOWN | BTN.RIGHT]) {
    for (const w of WALLS) {
      const p = createPlayerState(w.x - 60, w.y - 60);
      for (let t = 0; t < 240; t++) {
        stepPlayer(p, { buttons: dir | (t % 40 === 0 ? BTN.DASH : 0), aim: 0 });
        for (const o of WALLS) {
          const cx = Math.max(o.x, Math.min(p.x, o.x + o.w));
          const cy = Math.max(o.y, Math.min(p.y, o.y + o.h));
          assert.ok(Math.hypot(p.x - cx, p.y - cy) >= PLAYER_RADIUS - 0.5, `inside wall at ${p.x},${p.y}`);
        }
        assert.ok(p.x >= PLAYER_RADIUS && p.y >= PLAYER_RADIUS);
      }
    }
  }
});

test('simulation is deterministic (prediction depends on this)', () => {
  const inputs = Array.from({ length: 600 }, (_, i) => ({ buttons: (i * 7919) % 64, aim: Math.sin(i) * 3 }));
  const a = createPlayerState(300, 900), b = createPlayerState(300, 900);
  for (const i of inputs) { stepPlayer(a, i); stepPlayer(b, i); }
  assert.deepEqual(a, b);
});

test('fire rate and dash cooldown are enforced', () => {
  const p = createPlayerState(1200, 150);
  assert.equal(run(p, BTN.FIRE, TICK_RATE), Math.ceil(TICK_RATE / FIRE_COOLDOWN));
  p.overdrive = 1000;
  p.fireCd = 0;
  assert.equal(run(p, BTN.FIRE, TICK_RATE), TICK_RATE / (FIRE_COOLDOWN / 2));
  const d = createPlayerState(1200, 150);
  let dashes = 0;
  for (let i = 0; i < DASH_COOLDOWN * 2; i++) {
    stepPlayer(d, { buttons: BTN.DASH | BTN.RIGHT, aim: 0 });
    if (d.dashCd === DASH_COOLDOWN) dashes++;
  }
  assert.equal(dashes, 2);
});

test('segment/circle and segment/wall intersection', () => {
  assert.ok(Math.abs(segmentCircle(0, 0, 100, 0, 50, 0, 10) - 0.4) < 1e-9);
  assert.equal(segmentCircle(0, 0, 100, 0, 50, 30, 10), -1);
  assert.equal(segmentCircle(48, 0, 100, 0, 50, 0, 10), 0, 'starting inside counts as a hit');
  const w = WALLS[0];
  const t = firstWallHit(w.x - 100, w.y + w.h / 2, w.x + 10, w.y + w.h / 2);
  assert.ok(t > 0.85 && t < 0.92, `t=${t}`);
  assert.ok(firstWallHit(10, 10, -50, 10) >= 0, 'arena edge stops bullets');
});
