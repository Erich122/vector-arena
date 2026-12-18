// HTTP static server + WebSocket game server + room manager.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { handleUpgrade } from './ws.js';
import { Room } from './room.js';
import { TICK_RATE, MIN_COMBATANTS, MAX_HUMANS_PER_ROOM } from '../shared/constants.js';
import { MSG, decode, encodeError } from '../shared/protocol.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIRS = { '/shared/': path.join(ROOT, 'shared'), '/': path.join(ROOT, 'client') };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};
const ROOM_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const EMPTY_ROOM_TTL_MS = 30_000;

export function createGameServer({ log = console.log, bots = MIN_COMBATANTS } = {}) {
  const rooms = new Map();

  function newCode() {
    for (;;) {
      let code = '';
      for (let i = 0; i < 4; i++) code += ROOM_CODE_CHARS[Math.floor(Math.random() * ROOM_CODE_CHARS.length)];
      if (!rooms.has(code)) return code;
    }
  }

  function findRoom(request) {
    const code = request.trim().toUpperCase();
    if (code === '+') {
      const room = new Room(newCode(), { minCombatants: bots });
      rooms.set(room.code, room);
      return room;
    }
    if (code) {
      const room = rooms.get(code);
      if (!room) return { error: `Room ${code} does not exist` };
      if (room.isFull) return { error: `Room ${code} is full` };
      return room;
    }
    for (const room of rooms.values()) if (room.isPublic && !room.isFull) return room;
    const room = new Room(newCode(), { isPublic: true, minCombatants: bots });
    rooms.set(room.code, room);
    return room;
  }

  // ---------- HTTP ----------
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') {
      const body = JSON.stringify({
        ok: true,
        rooms: [...rooms.values()].map((r) => ({ code: r.code, public: r.isPublic, humans: r.humans, players: r.players.size })),
      });
      res.writeHead(200, { 'content-type': 'application/json' }).end(body);
      return;
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const prefix = pathname.startsWith('/shared/') ? '/shared/' : '/';
    const base = STATIC_DIRS[prefix];
    const file = path.resolve(base, '.' + pathname.slice(prefix.length - 1));
    if (!file.startsWith(base + path.sep)) { res.writeHead(403).end('Forbidden'); return; }
    try {
      const data = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[path.extname(file)] || 'application/octet-stream',
        'cache-control': 'no-cache',
      }).end(data);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    }
  });

  // ---------- WebSocket ----------
  server.on('upgrade', (req, socket) => {
    if (new URL(req.url, 'http://localhost').pathname !== '/ws') { socket.destroy(); return; }
    const conn = handleUpgrade(req, socket);
    if (!conn) return;
    const joinTimer = setTimeout(() => conn.close(4000, 'join timeout'), 5000);
    conn.once('message', (data) => {
      clearTimeout(joinTimer);
      let msg;
      try { msg = decode(data); } catch { conn.close(1007, 'bad message'); return; }
      if (msg.type !== MSG.JOIN) { conn.close(1008, 'join first'); return; }
      const room = findRoom(msg.room);
      if (room.error) { conn.send(encodeError(room.error)); conn.close(4004, room.error); return; }
      const player = room.addHuman(conn, msg);
      log(`[${room.code}] ${player.name} joined (${room.humans} human, ${room.players.size} total)`);
      conn.on('close', () => {
        room.removePlayer(player.id);
        log(`[${room.code}] ${player.name} left`);
      });
    });
    conn.on('close', () => clearTimeout(joinTimer));
  });

  // ---------- fixed-step game loop ----------
  // setInterval is coarse on Windows (~15.6 ms), so the loop measures real
  // elapsed time and runs as many 60 Hz ticks as are due.
  const tickMs = 1000 / TICK_RATE;
  let last = performance.now();
  let acc = 0;
  const loop = setInterval(() => {
    const now = performance.now();
    acc += Math.min(250, now - last);
    last = now;
    while (acc >= tickMs) {
      acc -= tickMs;
      for (const [code, room] of rooms) {
        if (room.humans === 0) {
          if (Date.now() - room.emptySince > EMPTY_ROOM_TTL_MS) rooms.delete(code);
          continue;
        }
        room.step();
      }
    }
  }, 4);

  return {
    server,
    rooms,
    close() {
      clearInterval(loop);
      for (const room of rooms.values()) for (const p of room.players.values()) p.conn?.close(1001, 'server shutdown');
      server.closeAllConnections?.();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// Run directly: `node server/index.js`
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const port = Number(process.env.PORT) || 8080;
  const host = process.env.HOST || '0.0.0.0';
  const requested = Number(process.env.BOTS ?? MIN_COMBATANTS);
  const bots = Number.isFinite(requested) ? Math.max(0, Math.min(MAX_HUMANS_PER_ROOM, requested)) : MIN_COMBATANTS;
  const game = createGameServer({ bots });
  game.server.listen(port, host, () => {
    console.log(`Vector is running → http://localhost:${port}`);
    console.log('Share http://<your-LAN-IP>:' + port + ' with friends on the same network.');
  });
  const shutdown = () => game.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
