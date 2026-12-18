// Game controller: lobby, input, client-side prediction + reconciliation,
// entity interpolation, event playback, announcer and HUD.
import {
  TICK_RATE, DT, INTERP_DELAY_TICKS, COLORS, BTN, PLAYER_RADIUS, DASH_COOLDOWN, MAX_HP, MAX_SHIELD,
  PICKUP, NAME_MAX, WEAPON, WEAPONS, SHOT, SHOTS, PHASE,
} from '/shared/constants.js';
import { PICKUPS } from '/shared/map.js';
import { createPlayerState, copyMotion, stepPlayer, shotsFor, railTrace, bulletPos, firstWallHit, segmentCircle } from '/shared/sim.js';
import { EVT, PFLAG } from '/shared/protocol.js';
import { Net } from './net.js';
import { Renderer, PICKUP_COLORS } from './render.js';
import { Sfx } from './audio.js';
import { setupTouch } from './touch.js';

const TICK_MS = 1000 / TICK_RATE;
const $ = (id) => document.getElementById(id);
const net = new Net();
const sfx = new Sfx();
const renderer = new Renderer($('game'));
const minimap = $('minimap').getContext('2d');
const LAG_STEPS = [0, 100, 200, 300];

const store = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};

const S = {
  inGame: false,
  seq: 0,
  pending: [],
  predicted: null,
  prev: null,
  offset: { x: 0, y: 0 },
  renderPos: { x: 1200, y: 1200 },
  aim: 0,
  myAlive: false,
  snapCamera: true,
  localBullets: [],
  remoteBullets: new Map(),
  shipPos: new Map(),
  events: [],
  keys: new Set(),
  mouse: { x: innerWidth / 2, y: innerHeight / 2, down: false },
  touchMove: null,
  touchAim: null,
  touchFire: false,
  isTouch: false,
  dashQueued: false,
  showStats: false,
  showGhosts: false,
  lagIdx: 0,
  corrections: 0,
  correctionRate: 0,
  lastError: 0,
  killerId: 0,
  deathPos: null,
  firstBlood: false,
  multi: new Map(),   // killer id -> { count, last }
  phase: PHASE.PLAY,
  color: Number(store.get('vector.color', Math.floor(Math.random() * COLORS.length))) % COLORS.length,
  bloom: store.get('vector.bloom', '1') === '1',
  slowFrames: 0,
};

// ---------------- lobby ----------------
$('name').value = store.get('vector.name', '');
$('name').maxLength = NAME_MAX;
const swatches = $('colors');
COLORS.forEach((c, i) => {
  const b = document.createElement('button');
  b.className = 'swatch';
  b.style.setProperty('--c', c);
  b.title = `Colour ${i + 1}`;
  b.onclick = () => { S.color = i; store.set('vector.color', i); paintSwatches(); };
  swatches.appendChild(b);
});
function paintSwatches() {
  [...swatches.children].forEach((b, i) => b.classList.toggle('active', i === S.color));
  document.documentElement.style.setProperty('--accent', COLORS[S.color]);
}
paintSwatches();

const invited = new URLSearchParams(location.search).get('room');
if (invited) {
  $('code').value = invited.toUpperCase().slice(0, 4);
  $('invite').textContent = `You were invited to room ${$('code').value}`;
  $('invite').hidden = false;
}

$('quick').onclick = () => start('');
$('create').onclick = () => start('+');
$('join').onclick = () => {
  const code = $('code').value.trim().toUpperCase();
  if (code.length !== 4) { lobbyError('Room codes have 4 characters'); return; }
  start(code);
};
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join').click(); });
$('name').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('quick').click(); });

function lobbyError(msg) { $('lobby-error').textContent = msg; }

function start(room) {
  const name = $('name').value.trim() || 'Pilot';
  store.set('vector.name', name);
  sfx.unlock();
  sfx.startMusic();
  lobbyError('');
  setLobbyBusy(true);
  net.connect({ name, color: S.color, room });
}

function setLobbyBusy(busy) {
  for (const id of ['quick', 'create', 'join']) $(id).disabled = busy;
  $('status').textContent = busy ? 'Connecting…' : '';
}

net.on('welcome', (msg) => {
  setLobbyBusy(false);
  resetMatch();
  S.inGame = true;
  $('lobby').hidden = true;
  $('hud').hidden = false;
  $('room-code').textContent = msg.room;
  history.replaceState(null, '', `?room=${msg.room}`);
  announce('FIGHT', '#ffffff', `Room ${msg.room}`);
});
net.on('error', (message) => { lobbyError(message); });
net.on('close', (reason) => {
  setLobbyBusy(false);
  if (S.inGame) lobbyError(reason);
  else if (!$('lobby-error').textContent) lobbyError(reason);
  leaveToLobby(false);
});
net.on('snapshot', onSnapshot);

$('leave').onclick = () => leaveToLobby(true);
$('copy-link').onclick = async () => {
  const link = `${location.origin}/?room=${net.room}`;
  try { await navigator.clipboard.writeText(link); toast('Invite link copied', '#9fb4ff'); }
  catch { window.prompt('Copy this invite link:', link); }
};
$('music-btn').onclick = () => toggleMusic();

function leaveToLobby(manual) {
  if (manual) net.disconnect();
  S.inGame = false;
  $('hud').hidden = true;
  $('lobby').hidden = false;
  $('podium').hidden = true;
  history.replaceState(null, '', '/');
}

function resetMatch() {
  S.seq = 0; S.pending = []; S.predicted = null; S.prev = null; S.myAlive = false;
  S.localBullets = []; S.remoteBullets.clear(); S.shipPos.clear(); S.events = [];
  S.offset = { x: 0, y: 0 }; S.snapCamera = true; S.corrections = 0;
  S.firstBlood = true; S.multi.clear(); S.phase = PHASE.PLAY;
  $('feed').innerHTML = '';
  $('podium').hidden = true;
}

function toggleMusic() {
  sfx.unlock();
  const on = sfx.toggleMusic();
  $('music-btn').classList.toggle('off', !on);
  toast(on ? 'Music on' : 'Music off', '#ccc');
}
$('music-btn').classList.toggle('off', !sfx.musicOn);

// ---------------- input ----------------
const KEYMAP = {
  KeyW: BTN.UP, ArrowUp: BTN.UP, KeyS: BTN.DOWN, ArrowDown: BTN.DOWN,
  KeyA: BTN.LEFT, ArrowLeft: BTN.LEFT, KeyD: BTN.RIGHT, ArrowRight: BTN.RIGHT,
};

addEventListener('keydown', (e) => {
  if (!S.inGame || e.target.tagName === 'INPUT') return;
  if (KEYMAP[e.code] || e.code === 'Space') e.preventDefault();
  S.keys.add(e.code);
  if (e.repeat) return;
  if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') S.dashQueued = true;
  if (e.code === 'F3') { e.preventDefault(); S.showStats = !S.showStats; $('netstats').hidden = !S.showStats; }
  if (e.code === 'KeyG') { S.showGhosts = !S.showGhosts; toast(S.showGhosts ? 'Server ghosts ON' : 'Server ghosts OFF', '#ccc'); }
  if (e.code === 'KeyL') {
    S.lagIdx = (S.lagIdx + 1) % LAG_STEPS.length;
    net.fakeLag = LAG_STEPS[S.lagIdx];
    net.ping = 0; // re-measure from scratch
    toast(net.fakeLag ? `Simulating +${net.fakeLag} ms latency` : 'Lag simulation off', '#ffcf5c');
  }
  if (e.code === 'KeyM') toast(sfx.toggleMute() ? 'Sound off' : 'Sound on', '#ccc');
  if (e.code === 'KeyN') toggleMusic();
  if (e.code === 'KeyB') {
    S.bloom = !S.bloom; store.set('vector.bloom', S.bloom ? '1' : '0');
    toast(S.bloom ? 'Bloom on' : 'Bloom off', '#ccc');
  }
});
addEventListener('keyup', (e) => S.keys.delete(e.code));
addEventListener('blur', () => { S.keys.clear(); S.mouse.down = false; });
addEventListener('mousemove', (e) => { S.mouse.x = e.clientX; S.mouse.y = e.clientY; });
$('game').addEventListener('mousedown', (e) => {
  if (e.button === 0) S.mouse.down = true;
  if (e.button === 2) S.dashQueued = true;
});
addEventListener('mouseup', (e) => { if (e.button === 0) S.mouse.down = false; });
$('game').addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('resize', () => renderer.resize());
setupTouch($('game'), S, () => { S.isTouch = true; });

function sampleButtons() {
  let b = 0;
  for (const k of S.keys) b |= KEYMAP[k] || 0;
  if (S.touchMove) {
    const { x, y } = S.touchMove;
    if (x > 0.38) b |= BTN.RIGHT;
    if (x < -0.38) b |= BTN.LEFT;
    if (y > 0.38) b |= BTN.DOWN;
    if (y < -0.38) b |= BTN.UP;
  }
  if (S.mouse.down || S.touchFire) b |= BTN.FIRE;
  if (S.dashQueued) { b |= BTN.DASH; S.dashQueued = false; }
  return b;
}

// ---------------- prediction ----------------
function fixedStep() {
  if (S.isTouch && S.touchAim !== null) S.aim = S.touchAim;
  else {
    const mw = renderer.screenToWorld(S.mouse.x, S.mouse.y);
    S.aim = Math.atan2(mw.y - S.renderPos.y, mw.x - S.renderPos.x);
  }
  const input = { seq: ++S.seq, buttons: sampleButtons(), aim: S.aim };
  net.sendInput(input);

  if (S.predicted && S.myAlive) {
    copyMotion(S.prev, S.predicted);
    const w = stepPlayer(S.predicted, input);
    if (w >= 0) onLocalFire(w);
    if (S.predicted.dashCd === DASH_COOLDOWN) {
      sfx.dash();
      for (let i = 0; i < 14; i++) renderer.trail(S.predicted.x, S.predicted.y, Math.atan2(S.predicted.vy, S.predicted.vx), COLORS[S.color], true);
    }
    S.pending.push(input);
    if (S.pending.length > 240) S.pending.shift();
  }
  stepLocalBullets();
}

function onLocalFire(w) {
  const p = S.predicted;
  const color = COLORS[S.color];
  const mx = p.x + Math.cos(p.aim) * 26, my = p.y + Math.sin(p.aim) * 26;
  renderer.recoil = 1;
  if (w === WEAPON.RAIL) {
    const targets = [...S.shipPos.values()].filter((s) => s.alive && s.id !== net.myId);
    const r = railTrace(p, targets, net.myId);
    renderer.beam(r.x0, r.y0, r.x1, r.y1, WEAPONS[WEAPON.RAIL].color);
    renderer.muzzle(mx, my, '#d9b8ff', 90);
    renderer.shake(6);
    sfx.rail();
    return;
  }
  for (const s of shotsFor(w, p)) {
    S.localBullets.push({ ...s, x: s.x0, y: s.y0, life: SHOTS[s.kind].life, fresh: true });
  }
  renderer.muzzle(mx, my, w === WEAPON.BLASTER ? color : WEAPONS[w].color, w === WEAPON.BLASTER ? 40 : 80);
  if (w === WEAPON.SCATTER) { sfx.scatter(); renderer.shake(4); }
  else if (w === WEAPON.ROCKET) { sfx.rocket(); renderer.shake(3); }
  else sfx.shoot();
}

function onSnapshot(snap) {
  const me = snap.players.get(net.myId);
  queueSnapshotEvents(snap);
  trackRemoteBullets(snap);
  if (snap.phase !== S.phase) onPhaseChange(snap);
  if (!me) return;
  const alive = (me.flags & PFLAG.ALIVE) !== 0;

  if (alive && !S.myAlive) {
    S.predicted = copyMotion(createPlayerState(), me);
    S.prev = copyMotion(createPlayerState(), me);
    S.pending = S.pending.filter((i) => i.seq > snap.ack);
    S.offset = { x: 0, y: 0 };
    S.snapCamera = true;
  } else if (alive) {
    // Reconciliation: rewind to the authoritative state the server acknowledged,
    // then replay every input it has not processed yet.
    S.pending = S.pending.filter((i) => i.seq > snap.ack);
    const s = copyMotion(createPlayerState(), me);
    for (const input of S.pending) stepPlayer(s, input);
    const ex = S.predicted.x - s.x, ey = S.predicted.y - s.y;
    const err = Math.hypot(ex, ey);
    if (err > 0.5) { S.corrections++; S.lastError = err; }
    if (err < 120) { S.offset.x += ex; S.offset.y += ey; } else { S.offset = { x: 0, y: 0 }; }
    S.prev.x -= ex; S.prev.y -= ey;
    copyMotion(S.predicted, s);
  } else if (S.myAlive) {
    S.deathPos = { ...S.renderPos };
  }
  S.myAlive = alive;
}

function onPhaseChange(snap) {
  S.phase = snap.phase;
  if (snap.phase === PHASE.INTERMISSION) showPodium(snap);
  else { $('podium').hidden = true; S.firstBlood = true; S.multi.clear(); }
}

// ---------------- projectiles ----------------
function stepLocalBullets() {
  S.localBullets = S.localBullets.filter((b) => {
    const def = SHOTS[b.kind];
    const step = def.speed * DT;
    const fx = b.fresh ? b.ox : b.x, fy = b.fresh ? b.oy : b.y;
    const nx = b.fresh ? b.x : b.x + Math.cos(b.angle) * step;
    const ny = b.fresh ? b.y : b.y + Math.sin(b.angle) * step;
    b.fresh = false;
    let t = firstWallHit(fx, fy, nx, ny, def.radius);
    let hitShip = false;
    for (const [id, p] of S.shipPos) {
      if (id === net.myId || !p.alive) continue;
      const ht = segmentCircle(fx, fy, nx, ny, p.x, p.y, PLAYER_RADIUS + def.radius);
      if (ht >= 0 && (t < 0 || ht < t)) { t = ht; hitShip = true; }
    }
    const expired = --b.life <= 0;
    if (t < 0 && !expired) { b.x = nx; b.y = ny; return true; }
    const tt = t < 0 ? 1 : t;
    const x = fx + (nx - fx) * tt, y = fy + (ny - fy) * tt;
    if (b.kind === SHOT.ROCKET) { // own rockets explode locally right away
      renderer.blast(x, y, COLORS[S.color]);
      renderer.shake(10 * nearFactor(x, y) + 2);
      sfx.boom(Math.max(0.3, nearFactor(x, y)));
    } else if (t >= 0) {
      renderer.spark(x, y, hitShip ? '#ffffff' : COLORS[S.color], hitShip ? 5 : 6, 200);
    }
    return false;
  });
}

function trackRemoteBullets(snap) {
  const seen = new Set();
  for (const b of snap.bullets) {
    if (b.owner === net.myId) continue;
    seen.add(b.id);
    let rec = S.remoteBullets.get(b.id);
    if (!rec || rec.spawnTick !== b.spawnTick) {
      const def = SHOTS[b.kind];
      rec = { ...b, endTick: b.spawnTick + def.life, wall: null, removedAt: Infinity, sparked: false, flashed: false };
      const end = bulletPos(b, rec.endTick);
      const t = firstWallHit(b.x0, b.y0, end.x, end.y, def.radius);
      if (t >= 0) {
        rec.endTick = b.spawnTick + t * def.life;
        rec.wall = { x: b.x0 + (end.x - b.x0) * t, y: b.y0 + (end.y - b.y0) * t };
      }
      S.remoteBullets.set(b.id, rec);
    }
  }
  for (const rec of S.remoteBullets.values()) {
    if (!seen.has(rec.id) && rec.removedAt === Infinity) rec.removedAt = snap.tick;
  }
}

function remoteBulletsAt(rt) {
  const out = [];
  for (const [id, rec] of S.remoteBullets) {
    const end = Math.min(rec.endTick, rec.removedAt);
    if (rt > end + 30) { S.remoteBullets.delete(id); continue; }
    if (rt < rec.spawnTick) continue;
    if (!rec.flashed) {
      rec.flashed = true;
      renderer.muzzle(rec.x0, rec.y0, rec.kind === SHOT.ROCKET ? '#ff8a3d' : colorOf(rec.owner), rec.kind === SHOT.BOLT ? 36 : 70);
      const near = nearFactor(rec.x0, rec.y0);
      if (near > 0.2 && rec.kind === SHOT.BOLT) sfx.shoot(near * 0.6);
      if (near > 0.1 && rec.kind === SHOT.ROCKET) sfx.rocket();
      if (near > 0.1 && rec.kind === SHOT.PELLET && rec.id % 7 === 0) sfx.scatter();
    }
    if (rt > end) {
      if (rec.wall && !rec.sparked && rec.endTick <= rec.removedAt && rec.kind !== SHOT.ROCKET) {
        rec.sparked = true;
        renderer.spark(rec.wall.x, rec.wall.y, colorOf(rec.owner), 6);
      }
      continue;
    }
    const p = bulletPos(rec, rt);
    out.push({ x: p.x, y: p.y, angle: rec.angle, kind: rec.kind, color: colorOf(rec.owner) });
  }
  return out;
}

// ---------------- events ----------------
function queueSnapshotEvents(snap) {
  for (const e of snap.events) {
    // Events about remote players play back on the interpolated timeline;
    // anything that happens to us plays immediately.
    e.tick = snap.tick - 2;
    e.now = (e.type === EVT.HIT && e.target === net.myId) || (e.type === EVT.KILL && e.victim === net.myId)
      || (e.type === EVT.PICKUP && e.player === net.myId) || (e.type === EVT.SPAWN && e.player === net.myId)
      || e.type === EVT.ROUND_END || e.type === EVT.ROUND_START;
    e.snap = snap;
    S.events.push(e);
  }
}

function playEvents(rt) {
  S.events = S.events.filter((e) => {
    if (!e.now && e.tick > rt) return true;
    handleEvent(e);
    return false;
  });
}

function posOf(id, snap) {
  if (id === net.myId && S.myAlive) return S.renderPos;
  const p = S.shipPos.get(id) || snap?.players.get(id);
  return p ? { x: p.x, y: p.y } : null;
}

function nameOf(id) { return net.roster.get(id)?.name ?? '???'; }
function colorOf(id) { return COLORS[net.roster.get(id)?.color ?? 0]; }
function nearFactor(x, y) { return Math.max(0, 1 - Math.hypot(x - renderer.cam.x, y - renderer.cam.y) / 1100); }

const MULTI = ['', '', 'DOUBLE KILL', 'TRIPLE KILL', 'MULTI KILL', 'MONSTER KILL'];
const SPREE = { 3: 'KILLING SPREE', 5: 'RAMPAGE', 7: 'UNSTOPPABLE', 10: 'GODLIKE' };

function handleEvent(e) {
  const me = net.myId;
  if (e.type === EVT.HIT) {
    renderer.spark(e.x, e.y, e.dmg ? colorOf(e.target) : '#ffffff', e.dmg ? 10 : 5);
    if (e.dmg) renderer.flashShip(e.target);
    if (e.attacker === me && e.dmg && e.target !== me) {
      renderer.hitFlash = 0.16;
      renderer.damageText(e.x, e.y, String(e.dmg), e.dmg >= 40 ? '#ffd36b' : '#ffffff', e.dmg >= 40);
      sfx.hitMarker();
    }
    if (e.target === me && e.dmg) {
      renderer.hurt = Math.min(1, 0.4 + e.dmg / 40);
      renderer.shake(5 + e.dmg / 6);
      sfx.hurt();
      const from = e.attacker !== me ? posOf(e.attacker, e.snap) : null;
      if (from) renderer.damageFrom(Math.atan2(from.y - S.renderPos.y, from.x - S.renderPos.x));
    }
  } else if (e.type === EVT.KILL) {
    const p = posOf(e.victim, e.snap);
    if (p) {
      const ship = S.shipPos.get(e.victim);
      renderer.explosion(p.x, p.y, colorOf(e.victim));
      renderer.shatter(p.x, p.y, ship ? ship.aim : 0, colorOf(e.victim), ship?.vx, ship?.vy);
      const near = e.victim === me ? 1 : nearFactor(p.x, p.y);
      renderer.shake(16 * near);
      if (near > 0) sfx.explode(near);
    }
    feed(e.killer, e.victim);
    if (e.victim === me) S.killerId = e.killer;
    if (e.killer === e.victim) return;
    if (S.firstBlood) {
      S.firstBlood = false;
      announce('FIRST BLOOD', '#ff4d6a', `${nameOf(e.killer)} drew first blood`);
    }
    const now = performance.now();
    const m = S.multi.get(e.killer);
    const count = m && now - m.last < 3500 ? m.count + 1 : 1;
    S.multi.set(e.killer, { count, last: now });
    if (e.killer === me) {
      sfx.kill();
      const streak = e.snap.players.get(me)?.streak ?? 0;
      if (count >= 2) announce(MULTI[Math.min(count, 5)], colorOf(me));
      else if (SPREE[streak]) announce(SPREE[streak], colorOf(me));
      else toast(`ELIMINATED ${nameOf(e.victim)}`, colorOf(me));
    } else {
      const streak = e.snap.players.get(e.killer)?.streak ?? 0;
      if (streak >= 5 && SPREE[streak]) toast(`${nameOf(e.killer)} · ${SPREE[streak]}`, colorOf(e.killer));
    }
  } else if (e.type === EVT.PICKUP) {
    const pk = PICKUPS[e.index];
    if (!pk) return;
    const weapon = pk.kind === PICKUP.WEAPON ? e.snap.players.get(e.player)?.weapon : 0;
    const color = pk.kind === PICKUP.WEAPON ? WEAPONS[weapon]?.color || '#fff' : PICKUP_COLORS[pk.kind];
    renderer.spark(pk.x, pk.y, color, 16, 220);
    if (e.player === me) {
      if (pk.kind === PICKUP.WEAPON) {
        sfx.weaponPickup();
        toast(`${WEAPONS[weapon].name} · ${WEAPONS[weapon].ammo} SHOTS`, color);
      } else {
        sfx.pickup();
        toast(pk.kind === PICKUP.HEALTH ? '+40 HULL' : pk.kind === PICKUP.SHIELD ? 'SHIELD CHARGED' : 'OVERDRIVE · DOUBLE FIRE RATE', color);
      }
    }
  } else if (e.type === EVT.SPAWN) {
    const p = e.snap.players.get(e.player);
    if (p) renderer.rings.push({ x: p.x, y: p.y, r: 60, max: 10, life: 0.4, total: 0.4, color: colorOf(e.player) });
    if (e.player === me) sfx.spawn();
  } else if (e.type === EVT.RAIL) {
    if (e.owner === me) return; // already drawn when we fired
    renderer.beam(e.x0, e.y0, e.x1, e.y1, WEAPONS[WEAPON.RAIL].color);
    const near = nearFactor(e.x0, e.y0);
    if (near > 0.05) { sfx.rail(); renderer.shake(3 * near); }
  } else if (e.type === EVT.EXPLODE) {
    if (e.owner === me) return; // our own rockets explode locally
    renderer.blast(e.x, e.y, colorOf(e.owner));
    const near = nearFactor(e.x, e.y);
    renderer.shake(12 * near);
    if (near > 0) sfx.boom(near);
  } else if (e.type === EVT.ROUND_END) {
    sfx.fanfare();
    $('podium-title').textContent = e.winner === me ? 'VICTORY' : 'ROUND OVER';
    $('podium-sub').textContent = e.winner === me ? 'You won the round' : `${nameOf(e.winner)} wins the round`;
  } else if (e.type === EVT.ROUND_START) {
    announce('ROUND START', '#ffffff', 'First to the top of the board wins');
  }
}

// ---------------- HUD ----------------
let toastTimer = 0;
function toast(text, color = '#fff') {
  const el = $('toast');
  el.textContent = text;
  el.style.color = color;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

let announceTimer = 0;
function announce(text, color = '#fff', sub = '') {
  const el = $('announce');
  el.querySelector('.big').textContent = text;
  el.querySelector('.sub').textContent = sub;
  el.style.color = color;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  sfx.announce();
  clearTimeout(announceTimer);
  announceTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

function feed(killer, victim) {
  const row = document.createElement('div');
  row.className = 'feed-row';
  const k = document.createElement('span');
  k.textContent = nameOf(killer);
  k.style.color = colorOf(killer);
  const v = document.createElement('span');
  v.textContent = nameOf(victim);
  v.style.color = colorOf(victim);
  if (killer === victim) row.append(v, document.createTextNode(' self-destructed'));
  else row.append(k, document.createTextNode(' ⟶ '), v);
  if (killer === net.myId || victim === net.myId) row.classList.add('mine');
  $('feed').prepend(row);
  while ($('feed').children.length > 5) $('feed').lastChild.remove();
  setTimeout(() => row.classList.add('fade'), 5000);
  setTimeout(() => row.remove(), 5600);
}

function showPodium(snap) {
  const rows = [...snap.players.values()].sort((a, b) => b.score - a.score || a.deaths - b.deaths).slice(0, 3);
  const el = $('podium-places');
  el.innerHTML = '';
  const order = [1, 0, 2]; // 2nd, 1st, 3rd
  for (const i of order) {
    const p = rows[i];
    if (!p) continue;
    const col = document.createElement('div');
    col.className = `place p${i + 1}`;
    col.style.setProperty('--c', colorOf(p.id));
    const name = document.createElement('div'); name.className = 'pname'; name.textContent = nameOf(p.id);
    const stat = document.createElement('div'); stat.className = 'pstat'; stat.textContent = `${p.score} K · ${p.deaths} D`;
    const block = document.createElement('div'); block.className = 'block'; block.textContent = i + 1;
    col.append(name, stat, block);
    el.appendChild(col);
  }
  $('podium').hidden = false;
}

let hudClock = 0;
function updateHud(dt, rt) {
  const snap = net.latest;
  const me = snap?.players.get(net.myId);
  if (!me) return;
  const hp = S.myAlive ? me.hp : 0;
  $('hp-fill').style.width = `${(hp / MAX_HP) * 100}%`;
  $('hp-fill').classList.toggle('low', hp <= 35);
  $('hp-text').textContent = hp;
  $('shield-fill').style.width = `${(me.shield / MAX_SHIELD) * 100}%`;
  const dashCd = S.predicted ? S.predicted.dashCd : 0;
  $('dash').style.setProperty('--p', 1 - dashCd / DASH_COOLDOWN);
  $('dash').classList.toggle('ready', dashCd === 0);
  const od = S.predicted ? S.predicted.overdrive : 0;
  $('overdrive').hidden = od <= 0;
  $('od-time').textContent = (od / TICK_RATE).toFixed(1);

  const w = S.predicted && S.myAlive ? S.predicted.weapon : me.weapon;
  const ammo = S.predicted && S.myAlive ? S.predicted.ammo : me.ammo;
  const wEl = $('weapon');
  wEl.style.setProperty('--wc', w ? WEAPONS[w].color : 'var(--accent)');
  $('weapon-name').textContent = WEAPONS[w].name;
  $('weapon-ammo').textContent = w ? '▮'.repeat(ammo) + '▯'.repeat(Math.max(0, WEAPONS[w].ammo - ammo)) : '∞';

  const t = snap.timeLeft;
  $('timer').textContent = snap.phase === PHASE.INTERMISSION ? `NEXT ROUND ${t}` : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  $('timer').classList.toggle('urgent', snap.phase === PHASE.PLAY && t <= 10);
  if (snap.phase === PHASE.INTERMISSION) $('podium-next').textContent = `Next round in ${t}`;

  const dead = !S.myAlive && snap.phase === PHASE.PLAY;
  $('death').hidden = !dead;
  if (dead) {
    $('killer').textContent = S.killerId ? (S.killerId === net.myId ? 'yourself' : nameOf(S.killerId)) : '—';
    $('killer').style.color = S.killerId ? colorOf(S.killerId) : '#fff';
    $('respawn').textContent = Math.max(1, Math.ceil(me.respawn / TICK_RATE));
  }

  hudClock -= dt;
  if (hudClock > 0) return;
  hudClock = 0.25;
  const rows = [...snap.players.values()].sort((a, b) => b.score - a.score || a.deaths - b.deaths);
  $('board').innerHTML = '';
  const head = document.createElement('div');
  head.className = 'board-head';
  head.innerHTML = '<span>PILOT</span><span>K</span><span>D</span>';
  $('board').appendChild(head);
  rows.forEach((p, i) => {
    const r = document.createElement('div');
    r.className = 'board-row' + (p.id === net.myId ? ' me' : '');
    const name = document.createElement('span');
    name.textContent = `${i + 1}. ${nameOf(p.id)}`;
    name.style.color = colorOf(p.id);
    const k = document.createElement('span'); k.textContent = p.score;
    const d = document.createElement('span'); d.textContent = p.deaths;
    r.append(name, k, d);
    $('board').appendChild(r);
  });
  if (S.showStats) {
    const buffer = snap.tick - rt;
    $('netstats').textContent = [
      `ping        ${Math.round(net.ping)} ms${net.fakeLag ? ` (incl. +${net.fakeLag} simulated)` : ''}`,
      `snapshots   ${net.stats.snapRate}/s  ${net.stats.kbps.toFixed(1)} KB/s`,
      `server tick ${snap.tick}`,
      `interp buf  ${Math.round(buffer * TICK_MS)} ms`,
      `unacked in  ${S.pending.length}`,
      `corrections ${S.correctionRate}/s  last ${S.lastError.toFixed(1)} px`,
      `bullets     ${S.localBullets.length} local / ${S.remoteBullets.size} remote`,
      `particles   ${renderer.particles.length}`,
      `fps         ${Math.round(fps)}${S.bloom && renderer.bloom ? '  bloom' : ''}`,
    ].join('\n');
  }
}
setInterval(() => { S.correctionRate = S.corrections; S.corrections = 0; }, 1000);

// ---------------- frame loop ----------------
let acc = 0;
let lastFrame = performance.now();
let fps = 60;

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return a + d * t;
}

function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  fps = fps * 0.95 + (dt > 0 ? 1 / dt : 60) * 0.05;
  // Drop bloom automatically on slow machines.
  if (S.bloom && fps < 38) { if (++S.slowFrames > 180) { S.bloom = false; toast('Bloom off for performance (B to toggle)', '#ccc'); } } else S.slowFrames = 0;

  if (S.inGame && net.latest) {
    acc += dt * 1000;
    let steps = 0;
    while (acc >= TICK_MS && steps < 5) { fixedStep(); acc -= TICK_MS; steps++; }
    if (steps === 5) acc = 0;
    renderGame(dt, acc / TICK_MS);
  } else {
    renderIdle(dt, now / 1000);
  }
  requestAnimationFrame(frame);
}

function pickupsFrom(snap) {
  let crate = 0;
  return PICKUPS.map((p, i) => ({
    ...p,
    active: snap ? (snap.pickupMask & (1 << i)) !== 0 : true,
    weapon: p.kind === PICKUP.WEAPON ? (snap ? snap.crates[crate++] : 1 + (crate++ % 3)) : 0,
  }));
}

function renderGame(dt, alpha) {
  const rt = net.serverTickNow() - INTERP_DELAY_TICKS;
  const br = net.bracket(rt);
  const ships = [];
  S.shipPos.clear();

  if (br) {
    const ids = new Set([...br.a.players.keys(), ...br.b.players.keys()]);
    for (const id of ids) {
      if (id === net.myId) continue;
      const pa = br.a.players.get(id) || br.b.players.get(id);
      const pb = br.b.players.get(id) || pa;
      const cur = br.t < 0.5 ? pa : pb;
      let x, y;
      if (Math.hypot(pb.x - pa.x, pb.y - pa.y) > 200) { x = pb.x; y = pb.y; }
      else { x = pa.x + (pb.x - pa.x) * br.t; y = pa.y + (pb.y - pa.y) * br.t; }
      if (br.ahead) { // brief extrapolation if snapshots are late
        const k = Math.min(br.ahead, 6) * DT;
        x += pb.vx * k; y += pb.vy * k;
      }
      const ship = {
        id, x, y, aim: lerpAngle(pa.aim, pb.aim, br.t), vx: pb.vx, vy: pb.vy,
        color: colorOf(id), name: nameOf(id), hp: cur.hp, shield: cur.shield,
        alive: (cur.flags & PFLAG.ALIVE) !== 0, spawnShield: (cur.flags & PFLAG.SPAWN_SHIELD) !== 0,
        overdrive: cur.overdrive > 0, dashing: cur.dashT > 0, isMe: false, weapon: cur.weapon,
      };
      ships.push(ship);
      S.shipPos.set(id, ship);
    }
  }

  const meSnap = net.latest.players.get(net.myId);
  if (S.myAlive && S.predicted) {
    const k = Math.exp(-dt * 12);
    S.offset.x *= k; S.offset.y *= k;
    S.renderPos = {
      x: S.prev.x + (S.predicted.x - S.prev.x) * alpha + S.offset.x,
      y: S.prev.y + (S.predicted.y - S.prev.y) * alpha + S.offset.y,
    };
    const ship = {
      id: net.myId, x: S.renderPos.x, y: S.renderPos.y, aim: S.aim, vx: S.predicted.vx, vy: S.predicted.vy,
      color: COLORS[S.color], name: '', hp: meSnap?.hp ?? MAX_HP, shield: meSnap?.shield ?? 0, alive: true,
      spawnShield: meSnap ? (meSnap.flags & PFLAG.SPAWN_SHIELD) !== 0 : false,
      overdrive: S.predicted.overdrive > 0, dashing: S.predicted.dashT > 0, isMe: true, weapon: S.predicted.weapon,
    };
    ships.push(ship);
    S.shipPos.set(net.myId, ship);
  }

  for (const s of ships) {
    if (!s.alive) continue;
    const speed = Math.hypot(s.vx, s.vy);
    if (speed > 60 && Math.random() < (s.dashing ? 1 : 0.6)) {
      renderer.trail(s.x, s.y, Math.atan2(s.vy, s.vx), s.overdrive ? '#ffa53d' : s.color, s.dashing);
    }
  }

  playEvents(rt);

  let cam = S.renderPos;
  if (!S.myAlive) cam = S.shipPos.get(S.killerId)?.alive ? S.shipPos.get(S.killerId) : (S.deathPos || S.renderPos);

  const bullets = remoteBulletsAt(rt);
  for (const b of S.localBullets) bullets.push({ x: b.x, y: b.y, angle: b.angle, kind: b.kind, color: COLORS[S.color] });

  const pickups = pickupsFrom(net.latest);

  let ghosts = null;
  if (S.showGhosts) {
    ghosts = [...net.latest.players.values()].filter((p) => p.flags & PFLAG.ALIVE).map((p) => ({
      x: p.x, y: p.y, color: p.id === net.myId ? '#ffffff' : '#ffcf5c', label: p.id === net.myId ? 'server (you)' : 'server',
    }));
  }

  renderer.update(dt);
  renderer.draw({
    cam, dt, time: performance.now() / 1000, ships, bullets, pickups, ghosts, bloom: S.bloom,
    mouse: S.mouse, showCrosshair: S.myAlive && !S.isTouch, snapCamera: S.snapCamera,
    me: S.myAlive ? S.renderPos : null,
  });
  S.snapCamera = false;
  if (!S.isTouch) renderer.drawMinimap(minimap, 180, ships, pickups);
  updateHud(dt, rt);
}

// Lobby background: a slow drift over the empty arena.
function renderIdle(dt, t) {
  renderer.update(dt);
  renderer.draw({
    cam: { x: 1200 + Math.cos(t * 0.07) * 700, y: 1200 + Math.sin(t * 0.05) * 700 }, dt, time: t, bloom: S.bloom,
    ships: [], bullets: [], pickups: pickupsFrom(null), showCrosshair: false,
  });
}

requestAnimationFrame(frame);
