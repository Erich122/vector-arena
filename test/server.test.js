import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createGameServer } from '../server/index.js';
import { acceptKey } from '../server/ws.js';
import { Room } from '../server/room.js';
import { Bot } from '../server/bot.js';
import { MSG, EVT, PFLAG, decode, encodeJoin, encodeInput } from '../shared/protocol.js';
import { BTN, MIN_COMBATANTS, PLAYER_RADIUS, ARENA_W, ARENA_H, PHASE } from '../shared/constants.js';
import { WALLS } from '../shared/map.js';

let game, base, wsBase;

before(async () => {
  game = createGameServer({ log: () => {} });
  await new Promise((r) => game.server.listen(0, '127.0.0.1', r));
  const { port } = game.server.address();
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;
});
after(() => game.close());

test('RFC 6455 accept key', () => {
  assert.equal(acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('static files are served and path traversal is blocked', async () => {
  const html = await fetch(base + '/');
  assert.equal(html.status, 200);
  assert.match(await html.text(), /VECTOR/);
  const js = await fetch(base + '/shared/sim.js');
  assert.match(js.headers.get('content-type'), /javascript/);
  const evil = await fetch(base + '/shared/..%2f..%2fpackage.json');
  assert.ok([403, 404].includes(evil.status), `status ${evil.status}`);
  const health = await (await fetch(base + '/health')).json();
  assert.equal(health.ok, true);
});

function connect(room = '') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase);
    ws.binaryType = 'arraybuffer';
    const inbox = [];
    const waiters = [];
    ws.onmessage = (e) => {
      const msg = decode(e.data);
      const w = waiters.findIndex((x) => x.pred(msg));
      if (w >= 0) waiters.splice(w, 1)[0].resolve(msg); else inbox.push(msg);
    };
    ws.onerror = reject;
    ws.onopen = () => {
      ws.send(encodeJoin({ name: 'Tester', color: 1, room }));
      resolve({
        ws,
        next(pred, timeout = 3000) {
          const i = inbox.findIndex(pred);
          if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error('timed out waiting for message')), timeout);
            waiters.push({ pred, resolve: (m) => { clearTimeout(t); res(m); } });
          });
        },
        drain() { inbox.length = 0; },
      });
    };
  });
}

test('join, receive world state and move under server authority', async () => {
  const c = await connect('+');
  const welcome = await c.next((m) => m.type === MSG.WELCOME);
  assert.match(welcome.room, /^[A-Z2-9]{4}$/);
  const roster = await c.next((m) => m.type === MSG.ROSTER);
  assert.equal(roster.players.length, MIN_COMBATANTS, 'bots fill the room');
  const alive = await c.next((m) => m.type === MSG.SNAPSHOT && (m.players.find((p) => p.id === welcome.id)?.flags & PFLAG.ALIVE));
  const start = alive.players.find((p) => p.id === welcome.id);

  const dir = start.x < ARENA_W / 2 ? BTN.RIGHT : BTN.LEFT;
  for (let seq = 1; seq <= 30; seq++) c.ws.send(encodeInput({ seq, buttons: dir, aim: 0 }));
  c.drain();
  const later = await c.next((m) => m.type === MSG.SNAPSHOT && m.ack === 30, 4000);
  const me = later.players.find((p) => p.id === welcome.id);
  assert.ok(Math.abs(me.x - start.x) > 50, `moved from ${start.x} to ${me.x}`);
  c.ws.close();
});

test('joining a missing room returns an error', async () => {
  const c = await connect('ZZZZ');
  const err = await c.next((m) => m.type === MSG.ERROR);
  assert.match(err.message, /does not exist/);
});

test('a second client can join the same private room', async () => {
  const a = await connect('+');
  const { room } = await a.next((m) => m.type === MSG.WELCOME);
  const b = await connect(room);
  const wb = await b.next((m) => m.type === MSG.WELCOME);
  assert.equal(wb.room, room);
  const roster = await a.next((m) => m.type === MSG.ROSTER && m.players.filter((p) => !p.bot).length === 2);
  assert.equal(roster.players.length, MIN_COMBATANTS, 'a bot left to make room');
  a.ws.close(); b.ws.close();
});

test('unmasked frames are rejected by the WebSocket layer', async () => {
  const { port } = game.server.address();
  const sock = net.connect(port, '127.0.0.1');
  await new Promise((r) => sock.once('connect', r));
  sock.write('GET /ws HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
  let data = Buffer.alloc(0);
  sock.on('data', (d) => { data = Buffer.concat([data, d]); });
  await new Promise((r) => setTimeout(r, 100));
  assert.match(data.toString(), /101 Switching Protocols/);
  sock.write(Buffer.from([0x82, 0x01, 0x01])); // binary, unmasked
  await new Promise((r) => sock.once('close', r));
  assert.ok(data.includes(Buffer.from([0x88])), 'server sent a close frame');
});

test('soak: 2 minutes of bot-only play stays valid and bots fight', () => {
  const room = new Room('TEST');
  for (let i = 0; i < 4; i++) room.createPlayer({ name: `B${i}`, color: i, bot: new Bot() }); // make it busy
  for (let t = 0; t < 60 * 120; t++) {
    room.step(); // also encodes snapshots, exercising the protocol under load
    for (const p of room.players.values()) {
      const s = p.state;
      assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y), 'position is finite');
      if (!p.alive) continue;
      assert.ok(s.x >= PLAYER_RADIUS - 1e-6 && s.x <= ARENA_W - PLAYER_RADIUS + 1e-6 && s.y >= PLAYER_RADIUS - 1e-6 && s.y <= ARENA_H - PLAYER_RADIUS + 1e-6);
      for (const w of WALLS) {
        const cx = Math.max(w.x, Math.min(s.x, w.x + w.w)), cy = Math.max(w.y, Math.min(s.y, w.y + w.h));
        assert.ok(Math.hypot(s.x - cx, s.y - cy) >= PLAYER_RADIUS - 0.5);
      }
    }
  }
  const kills = [...room.players.values()].reduce((n, p) => n + p.score, 0);
  assert.ok(kills >= 5, `bots scored ${kills} kills in 2 minutes`);
});

test('rounds end with a winner, then reset scores and respawn everyone', () => {
  const room = new Room('RND', { minCombatants: 6, roundTicks: 60 * 40 });
  const seen = [];
  const build = room.buildSnapshot.bind(room);
  room.buildSnapshot = () => { seen.push(...room.events.map((e) => e.type)); return build(); };
  for (let t = 0; t < 60 * 40 + 5; t++) room.step();
  assert.equal(room.phase, PHASE.INTERMISSION);
  assert.ok(seen.includes(EVT.ROUND_END));
  for (let t = 0; t < 60 * 10 + 5; t++) room.step();
  assert.equal(room.phase, PHASE.PLAY);
  assert.ok(seen.includes(EVT.ROUND_START));
  for (const p of room.players.values()) { assert.equal(p.score, 0); assert.ok(p.alive); }
});

test('rockets deal splash damage with knockback; own rockets hurt less', () => {
  const room = new Room('RKT', { minCombatants: 0 });
  const a = room.createPlayer({ name: 'A', color: 0 });
  const b = room.createPlayer({ name: 'B', color: 1 });
  room.step(); // both spawn
  a.spawnShield = b.spawnShield = 0;
  a.state.x = 1200; a.state.y = 300; b.state.x = 1260; b.state.y = 300;
  room.explode(1230, 300, a.id, null);
  assert.ok(b.hp < 100 && a.hp < 100 && a.hp > b.hp, `a=${a.hp} b=${b.hp}`);
  assert.ok(b.state.vx > 300 && a.state.vx < -100, 'pushed apart');
});
