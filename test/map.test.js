import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLAYER_RADIUS, PICKUP_RADIUS } from '../shared/constants.js';
import { WALLS, SPAWNS, PICKUPS, NAV, NAV_W, NAV_H, pointInWalls, findPath, lineOfSight } from '../shared/map.js';

test('layout is symmetric and spawns/pickups are clear of walls', () => {
  assert.equal(WALLS.length % 4, 0);
  assert.ok(SPAWNS.length >= 8);
  for (const s of SPAWNS) assert.ok(!pointInWalls(s.x, s.y, PLAYER_RADIUS + 4), `spawn ${s.x},${s.y}`);
  for (const p of PICKUPS) assert.ok(!pointInWalls(p.x, p.y, PICKUP_RADIUS), `pickup ${p.x},${p.y}`);
  assert.ok(PICKUPS.length <= 16, 'pickup state is sent as a 16-bit mask');
});

test('every open nav cell is reachable from the centre (no sealed pockets)', () => {
  const start = Math.floor(NAV_H / 2) * NAV_W + Math.floor(NAV_W / 2);
  assert.equal(NAV[start], 0);
  const seen = new Uint8Array(NAV.length);
  const queue = [start];
  seen[start] = 1;
  while (queue.length) {
    const i = queue.pop();
    const x = i % NAV_W, y = Math.floor(i / NAV_W);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      const j = ny * NAV_W + nx;
      if (nx >= 0 && ny >= 0 && nx < NAV_W && ny < NAV_H && !NAV[j] && !seen[j]) { seen[j] = 1; queue.push(j); }
    }
  }
  for (let i = 0; i < NAV.length; i++) if (!NAV[i]) assert.equal(seen[i], 1, `cell ${i} unreachable`);
});

test('A* finds wall-free paths between opposite corners', () => {
  const path = findPath(150, 150, 2250, 2250);
  assert.ok(path && path.length > 10);
  let prev = { x: 150, y: 150 };
  for (const p of path) {
    assert.ok(lineOfSight(prev.x, prev.y, p.x, p.y), `segment ${prev.x},${prev.y} -> ${p.x},${p.y} crosses a wall`);
    prev = p;
  }
  assert.deepEqual(path.at(-1), { x: 2250, y: 2250 });
});
