import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MSG, EVT, decode, encodeJoin, encodeInput, encodePing, encodeWelcome, encodeRoster,
  encodeSnapshot, setSnapshotAck, encodeError,
} from '../shared/protocol.js';

test('client messages round-trip', () => {
  assert.deepEqual(decode(encodeJoin({ name: 'Erich ⚡', color: 3, room: 'ABCD' })), { type: MSG.JOIN, name: 'Erich ⚡', color: 3, room: 'ABCD' });
  const input = decode(encodeInput({ seq: 4_000_000_000, buttons: 0b110101, aim: 1.25 }));
  assert.equal(input.seq, 4_000_000_000);
  assert.equal(input.buttons, 0b110101);
  assert.ok(Math.abs(input.aim - 1.25) < 1e-6);
  assert.equal(decode(encodePing(1234.5)).t, 1234.5);
});

test('server messages round-trip', () => {
  assert.deepEqual(decode(encodeWelcome({ id: 7, room: 'XY23', tick: 99 })), { type: MSG.WELCOME, id: 7, room: 'XY23', tick: 99 });
  assert.equal(decode(encodeError('Room full')).message, 'Room full');
  const roster = decode(encodeRoster([{ id: 1, color: 2, bot: true, name: 'Nyx [BOT]' }, { id: 2, color: 0, bot: false, name: 'Ana' }]));
  assert.deepEqual(roster.players[0], { id: 1, color: 2, bot: true, name: 'Nyx [BOT]' });
  assert.equal(roster.players[1].bot, false);
});

test('snapshot round-trip with per-client ack patching', () => {
  const player = {
    id: 3, x: 100.5, y: 200.25, vx: -12, vy: 330, aim: -2.5, hp: 63.4, shield: 20, flags: 3,
    dashT: 4, dashCd: 80, fireCd: 2, overdrive: 300, respawn: 0, score: 12, deaths: 4, streak: 2,
    weapon: 2, ammo: 4,
  };
  const bullet = { id: 65535, owner: 3, kind: 2, x0: 5, y0: 6, angle: 0.5, spawnTick: 123456 };
  const events = [
    { type: EVT.KILL, killer: 3, victim: 9 },
    { type: EVT.HIT, target: 9, attacker: 3, dmg: 18, x: 1000.4, y: -5 },
    { type: EVT.PICKUP, player: 3, index: 8 },
    { type: EVT.SPAWN, player: 9 },
    { type: EVT.RAIL, owner: 3, x0: 10, y0: 20, x1: 2000, y1: -3 },
    { type: EVT.EXPLODE, owner: 3, x: 50, y: 60 },
    { type: EVT.ROUND_END, winner: 3 },
    { type: EVT.ROUND_START },
  ];
  const bytes = encodeSnapshot({ tick: 500, phase: 1, timeLeft: 9, players: [player], bullets: [bullet], pickupMask: 0b101, crates: [1, 3], events });
  setSnapshotAck(bytes, 4242);
  const s = decode(bytes);
  assert.equal(s.tick, 500);
  assert.equal(s.ack, 4242);
  assert.equal(s.phase, 1);
  assert.equal(s.timeLeft, 9);
  assert.deepEqual(s.crates, [1, 3]);
  assert.equal(s.players[0].weapon, 2);
  assert.equal(s.players[0].ammo, 4);
  assert.equal(s.players[0].hp, 64, 'hp is rounded up so a live ship never shows 0');
  assert.equal(s.players[0].overdrive, 300);
  assert.ok(Math.abs(s.players[0].x - 100.5) < 1e-4);
  assert.deepEqual(s.bullets[0], bullet);
  assert.equal(s.pickupMask, 0b101);
  assert.deepEqual(s.events[1], { type: EVT.HIT, target: 9, attacker: 3, dmg: 18, x: 1000, y: -5 });
  assert.equal(s.events.length, 8);
  assert.deepEqual(s.events[4], { type: EVT.RAIL, owner: 3, x0: 10, y0: 20, x1: 2000, y1: -3 });
  assert.deepEqual(s.events[7], { type: EVT.ROUND_START });
});

test('truncated and unknown messages are rejected', () => {
  const bytes = encodeInput({ seq: 1, buttons: 0, aim: 0 });
  assert.throws(() => decode(bytes.subarray(0, 3)), RangeError);
  assert.throws(() => decode(new Uint8Array([200])), /unknown message/);
});
