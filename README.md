# Vector · Multiplayer Arena

A real-time multiplayer top-down shooter that runs in the browser. The game server is written in plain Node.js with **zero dependencies**: no Express, no `ws` and no Socket.IO. The WebSocket protocol, the binary networking and the game simulation are all implemented from scratch.

**▶ Play it live: [vector-arena-82l1.onrender.com](https://vector-arena-82l1.onrender.com)** · the free host sleeps when idle, so the first load can take ~50 s.

![Vector gameplay](docs/demo.gif)

<table><tr>
<td><img src="docs/gameplay.png" alt="Railgun hit with bloom"></td>
<td><img src="docs/podium.png" alt="End-of-round podium"></td>
</tr><tr>
<td><img src="docs/mobile.png" alt="Twin-stick touch controls on a phone"></td>
<td><img src="docs/lobby.png" alt="Lobby"></td>
</tr></table>

Up to 8 players per room fly neon ships around a symmetric arena, dash through fire and fight over weapon crates, health, shields and overdrive in 4-minute rounds. Bots join automatically and use A* to navigate, so the game is playable solo. It runs on desktop and on phones, where it uses twin-stick touch controls.

## Features

- **Weapons:** an infinite blaster, plus crates that hold one of three heavier guns:
  | Weapon | Ammo | Behaviour |
  | --- | --- | --- |
  | **Scatter** | 10 | Seven pellets in a fixed spread. The recoil can launch you backwards ("scatter-jumping"). |
  | **Railgun** | 5 | Instant hitscan beam that deals 65 damage. |
  | **Rockets** | 6 | Slow projectile with splash damage and knockback. Your own rockets hurt you at 35 % strength. |
- **Rounds:** 4-minute matches with a live timer and an animated podium for the top three, then a 10-second break before scores reset.
- **Announcer:** messages like FIRST BLOOD, DOUBLE/TRIPLE/MULTI KILL, KILLING SPREE, RAMPAGE and GODLIKE.
- **Effects:** a real-time bloom post-process, ships that shatter into line fragments, white hit flashes, red arcs showing which direction damage came from, screen shake, muzzle flashes, rocket trails, railgun beams and a parallax starfield. All of it is drawn in code, with no image assets.
- **Sound:** a synthwave soundtrack (bass, arpeggio with feedback delay, drums) and every sound effect are synthesised with the Web Audio API at runtime, so there are no audio files.
- **Mobile:** floating twin-stick touch controls. The left thumb moves, the right thumb aims and fires, and a button dashes.

## Run

1. Install **Node.js 22 LTS** or newer from [nodejs.org](https://nodejs.org).
2. Double-click **Start.cmd**, or run `npm start`.
3. Open <http://localhost:8080>. Start.cmd opens it for you.

To play with friends on the same network, give them `http://<your-LAN-IP>:8080`. Click **Copy invite link** in-game to share a private room. The first time you run it, Windows may ask whether to allow Node.js through the firewall.

| Setting | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | HTTP/WebSocket port |
| `BOTS` | `4` | Rooms are topped up with bots to this many ships (0–8) |

Run the test suite with `npm test`.

## Controls

| Input | Action |
| --- | --- |
| W A S D / arrows | Move |
| Mouse / left click | Aim / fire |
| Space, Shift or right click | Dash (1.5 s cooldown) |
| F3 | Network stats overlay |
| G | Draw the raw server positions ("ghosts") over the smoothed ones |
| L | Simulate extra latency: +100, +200 or +300 ms round trip |
| N / M / B | Music / all sound / bloom on or off |
| Touch | Left thumb moves, right thumb aims and fires, DASH button |

Use **L** and **G** together to see the netcode at work. Your ship still responds instantly with 300 ms of added lag, while its server ghost trails behind.

![Netcode debug view](docs/netcode.png)

## How the networking works

```mermaid
sequenceDiagram
    participant C as Client (60 Hz)
    participant S as Server (60 Hz, authoritative)
    C->>S: INPUT seq=41 {buttons, aim}
    Note over C: applies input 41 locally (prediction)
    C->>S: INPUT seq=42
    S->>C: SNAPSHOT tick=900, ack=41, all ships, bullets, events
    Note over C: rewind to server state at 41,<br/>replay 42..now (reconciliation)
    Note over C: other ships drawn 100 ms in the past,<br/>blended between two snapshots (interpolation)
```

- **Server authority.** Only the server decides positions, hits, damage, pickups and respawns. Clients send only intents: an input sequence number, a byte of button flags and an aim angle.
- **Shared deterministic simulation.** `shared/sim.js` runs on both sides. The server uses it as the authority, and the client runs the same code to predict its own ship. Because the simulation is deterministic, the replay after every snapshot usually lands exactly where the prediction was. In testing, the F3 overlay showed `corrections 0/s` even with 200 ms of simulated lag.
- **Client-side prediction and reconciliation.** Inputs are applied locally right away and kept until the server acknowledges them. Each snapshot carries the last input sequence the server processed. The client resets to that state and replays the inputs that are still pending. Any leftover error is blended out visually rather than snapped.
- **Entity interpolation.** Remote ships are drawn about 100 ms behind the estimated server clock, between the two snapshots that bracket that time. If a snapshot is late, ships extrapolate briefly. Teleports such as respawns are detected and snapped.
- **Analytic projectiles.** A projectile is fully defined by its kind, origin, angle and spawn tick, so clients can place it at any moment and compute its wall impact in advance. Your own shots are predicted locally for instant feedback: scatter spread is fixed rather than random, railgun beams are traced against the ships you see, and your rockets explode on your screen right away. Damage numbers only appear when the server confirms the hit.
- **Predicted weapons.** Ammo, cooldowns and recoil live in the shared simulation, so switching weapons, running out of ammo and scatter-jumping are all predicted without a round trip.
- **Binary protocol.** `shared/protocol.js` uses typed DataView encoding. A full snapshot with 8 ships and a screen full of bullets averages about **0.5 KB**, roughly 5–10 KB/s per client at 20 snapshots/s. The server encodes each snapshot once per room and patches only the 4-byte per-client ack field in place.
- **Cheat and abuse resistance.** A token bucket admits one input per tick on average, so a client with a sped-up clock can't move faster. Message size and input queue length are capped. Names are sanitised. Clients that fall behind (socket buffer over 256 KB) have snapshots skipped instead of queued.
- **Windows-proof timing.** Node's timers are coarse on Windows (about 15.6 ms), so the game loop measures real elapsed time and runs as many fixed 1/60 s ticks as are due.

### WebSocket server (`server/ws.js`)

This is a minimal implementation of RFC 6455: the upgrade handshake (`Sec-WebSocket-Accept`), frame parsing with 7/16/64-bit lengths, client masking (unmasked frames are rejected), fragmented messages, ping/pong, close codes, a payload size limit, idle timeouts and backpressure reporting.

### Bots (`server/bot.js`)

Bots generate exactly the same input packets as a human player, so they can't cheat. Each bot:

- Finds paths with **A*** on a 50 px navigation grid (binary heap, 8-way, no corner cutting) and smooths them by skipping to the farthest waypoint in line of sight.
- Chooses between hunting, circle-strafing at a preferred range, fetching health when low, collecting weapons and power-ups, and wandering.
- Leads its shots using the target's velocity and each weapon's projectile speed. It only fires the scatter gun up close and only fires the railgun when its aim is precise. Aim noise, limited turn speed and a reaction delay keep bots beatable.

## Performance

Measured on a 2-vCPU cloud VM:

| | |
| --- | --- |
| Server tick, 8 ships with A* bots and all weapons | **~47 µs** (0.3 % of the 16.7 ms tick budget) |
| Snapshot size | ~530 B average, ~830 B peak |
| Client | 60 fps Canvas 2D with quarter-resolution bloom; glow sprites are cached, walls built once as a `Path2D`, and bloom turns itself off on slow devices |

## Project layout

```
server/
  index.js     HTTP static server, room manager, fixed-step game loop
  ws.js        Zero-dependency RFC 6455 WebSocket server
  room.js      Match state: players, bullets, pickups, damage, snapshots
  bot.js       Bot AI (A* navigation, target selection, leading shots)
shared/        Runs on both server and browser (native ES modules)
  constants.js Tuning values
  sim.js       Deterministic movement, collision and projectile maths
  map.js       Mirrored arena layout, line of sight, nav grid + A*
  protocol.js  Binary encoder/decoder
client/
  main.js      Input, prediction/reconciliation, interpolation, events, HUD
  net.js       Connection, clock sync, snapshot buffer, latency simulator
  render.js    Neon Canvas renderer, particles, screen shake, minimap
  audio.js     Procedural Web Audio sound effects and synthwave soundtrack
  touch.js     Floating twin-stick touch controls
test/          node:test suites (24 tests)
```

## Tests

`npm test` runs these suites with the built-in `node:test` runner, with no test framework installed:

- **Protocol:** round-trips of every message type, ack patching, rejection of truncated messages.
- **Simulation:** speed limits, ships never ending up inside walls (every wall, six directions, with dashes), determinism over 600 random inputs, fire rate and dash cooldowns, intersection maths, weapon ammo and recoil, deterministic scatter spread, and railgun traces that stop at walls.
- **Map:** spawns and pickups are clear of walls, no sealed-off areas, and A* paths never cross a wall.
- **Server integration:** real WebSocket clients join rooms, move under server authority, get errors for missing rooms, share private rooms and are rejected when they send malformed frames. The suite also checks path traversal and the RFC handshake test vector.
- **Gameplay:** rocket splash damage and knockback, reduced self-damage, and rounds that end with a winner, then reset scores and respawn everyone.
- **Soak test:** two simulated minutes of an 8-bot match with every weapon in play. Every ship is checked every tick for valid, wall-free positions, and the bots have to score kills.

## Deploy

The included `Dockerfile` runs on any container host (Render, Fly.io, Railway). It serves the game and the WebSocket on a single port, and `/health` returns room status as JSON.

```
docker build -t vector . && docker run -p 8080:8080 vector
```

## Limitations and next steps

- **No lag compensation for hits.** You aim at remote ships about 100 ms in the past, and the server tests bullets against present positions. At high ping you have to lead your shots a little. The next step is server-side rewind: keep a short history of positions and test each bullet against where the shooter saw the target.
- Snapshots are full state rather than delta-compressed. At this size that is a reasonable trade, but delta compression against the last acknowledged snapshot would cut bandwidth by roughly 3–4×.

## Licence

MIT © Erich Dobre
