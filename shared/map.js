// Arena layout, line-of-sight and A* navigation. Pure functions, no I/O.
import { ARENA_W, ARENA_H, PICKUP } from './constants.js';

// One quadrant is authored by hand and mirrored four ways so the arena is fair.
const QUADRANT = [
  [300, 300, 260, 44],   // corner bracket
  [300, 300, 44, 260],
  [720, 160, 44, 300],   // edge pillars
  [160, 720, 300, 44],
  [640, 640, 150, 150],  // quadrant block
  [1000, 420, 400, 44],  // long cover between quadrants
  [420, 1000, 44, 400],
  [1010, 1010, 110, 40], // brackets around the centre
  [1010, 1010, 40, 110],
];

function mirror(list) {
  const out = [];
  const seen = new Set();
  for (const [x, y, w, h] of list) {
    const variants = [
      [x, y], [ARENA_W - x - w, y], [x, ARENA_H - y - h], [ARENA_W - x - w, ARENA_H - y - h],
    ];
    for (const [vx, vy] of variants) {
      const key = `${vx},${vy},${w},${h}`;
      if (!seen.has(key)) { seen.add(key); out.push({ x: vx, y: vy, w, h }); }
    }
  }
  return out;
}

function mirrorPoints(points) {
  const out = [];
  const seen = new Set();
  for (const p of points) {
    for (const [x, y] of [[p.x, p.y], [ARENA_W - p.x, p.y], [p.x, ARENA_H - p.y], [ARENA_W - p.x, ARENA_H - p.y]]) {
      const key = `${x},${y}`;
      if (!seen.has(key)) { seen.add(key); out.push({ ...p, x, y }); }
    }
  }
  return out;
}

export const WALLS = mirror(QUADRANT);

export const SPAWNS = mirrorPoints([{ x: 150, y: 150 }, { x: 1200, y: 150 }, { x: 150, y: 1200 }]);

export const PICKUPS = [
  ...mirrorPoints([{ x: 520, y: 520, kind: PICKUP.HEALTH }]),
  ...mirrorPoints([{ x: 1200, y: 600, kind: PICKUP.SHIELD }]).filter((p) => p.x === 1200),
  ...mirrorPoints([{ x: 600, y: 1200, kind: PICKUP.SHIELD }]).filter((p) => p.y === 1200),
  { x: 1200, y: 1200, kind: PICKUP.OVERDRIVE },
  ...mirrorPoints([{ x: 880, y: 880, kind: PICKUP.WEAPON }]),
];

export function pointInWalls(x, y, pad = 0) {
  for (const w of WALLS) {
    if (x > w.x - pad && x < w.x + w.w + pad && y > w.y - pad && y < w.y + w.h + pad) return true;
  }
  return false;
}

// Segment vs axis-aligned rectangle (slab method). Returns entry t in [0,1] or -1.
export function segmentRect(x1, y1, x2, y2, r, pad = 0) {
  const minX = r.x - pad, maxX = r.x + r.w + pad, minY = r.y - pad, maxY = r.y + r.h + pad;
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  if (clip(-dx, x1 - minX) && clip(dx, maxX - x1) && clip(-dy, y1 - minY) && clip(dy, maxY - y1)) return t0;
  return -1;
}

export function lineOfSight(x1, y1, x2, y2, pad = 0) {
  for (const w of WALLS) if (segmentRect(x1, y1, x2, y2, w, pad) >= 0) return false;
  return true;
}

// ---------- Navigation grid + A* (used by bots) ----------
export const NAV_CELL = 50;
export const NAV_W = Math.ceil(ARENA_W / NAV_CELL);
export const NAV_H = Math.ceil(ARENA_H / NAV_CELL);

export const NAV = (() => {
  const grid = new Uint8Array(NAV_W * NAV_H); // 1 = blocked
  const pad = 22; // keep bot paths a body-width away from walls
  for (let cy = 0; cy < NAV_H; cy++) {
    for (let cx = 0; cx < NAV_W; cx++) {
      const x = cx * NAV_CELL + NAV_CELL / 2, y = cy * NAV_CELL + NAV_CELL / 2;
      const edge = x < pad || y < pad || x > ARENA_W - pad || y > ARENA_H - pad;
      grid[cy * NAV_W + cx] = edge || pointInWalls(x, y, pad) ? 1 : 0;
    }
  }
  return grid;
})();

export function cellOf(x, y) {
  const cx = Math.min(NAV_W - 1, Math.max(0, Math.floor(x / NAV_CELL)));
  const cy = Math.min(NAV_H - 1, Math.max(0, Math.floor(y / NAV_CELL)));
  return cy * NAV_W + cx;
}

export function cellCenter(i) {
  return { x: (i % NAV_W) * NAV_CELL + NAV_CELL / 2, y: Math.floor(i / NAV_W) * NAV_CELL + NAV_CELL / 2 };
}

function nearestOpen(i) {
  if (!NAV[i]) return i;
  const cx = i % NAV_W, cy = Math.floor(i / NAV_W);
  for (let r = 1; r < 6; r++) {
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < NAV_W && y < NAV_H && !NAV[y * NAV_W + x]) return y * NAV_W + x;
    }
  }
  return i;
}

// Binary-heap A* with 8-way movement and no corner cutting. Returns world points.
export function findPath(sx, sy, tx, ty) {
  const start = nearestOpen(cellOf(sx, sy));
  const goal = nearestOpen(cellOf(tx, ty));
  if (start === goal) return [{ x: tx, y: ty }];
  const n = NAV_W * NAV_H;
  const g = new Float32Array(n).fill(Infinity);
  const came = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const gx = goal % NAV_W, gy = Math.floor(goal / NAV_W);
  const h = (i) => {
    const dx = Math.abs((i % NAV_W) - gx), dy = Math.abs(Math.floor(i / NAV_W) - gy);
    return Math.max(dx, dy) + 0.4142 * Math.min(dx, dy);
  };
  const heap = []; // [f, i]
  const push = (f, i) => {
    heap.push([f, i]);
    let k = heap.length - 1;
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (heap[p][0] <= heap[k][0]) break;
      [heap[p], heap[k]] = [heap[k], heap[p]]; k = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let k = 0;
      for (;;) {
        const l = 2 * k + 1, r = l + 1;
        let m = k;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === k) break;
        [heap[m], heap[k]] = [heap[k], heap[m]]; k = m;
      }
    }
    return top;
  };
  g[start] = 0;
  push(h(start), start);
  while (heap.length) {
    const [, cur] = pop();
    if (cur === goal) break;
    if (closed[cur]) continue;
    closed[cur] = 1;
    const cx = cur % NAV_W, cy = Math.floor(cur / NAV_W);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const x = cx + dx, y = cy + dy;
      if (x < 0 || y < 0 || x >= NAV_W || y >= NAV_H) continue;
      const ni = y * NAV_W + x;
      if (NAV[ni] || closed[ni]) continue;
      if (dx && dy && (NAV[cy * NAV_W + x] || NAV[y * NAV_W + cx])) continue;
      const ng = g[cur] + (dx && dy ? 1.4142 : 1);
      if (ng < g[ni]) { g[ni] = ng; came[ni] = cur; push(ng + h(ni), ni); }
    }
  }
  if (came[goal] === -1) return null;
  const cells = [];
  for (let c = goal; c !== start; c = came[c]) cells.push(c);
  cells.reverse();
  const pts = cells.map(cellCenter);
  pts[pts.length - 1] = { x: tx, y: ty };
  return pts;
}
