// Values shared by the server simulation and the client prediction.
// Changing one of these changes the game for both sides.

export const TICK_RATE = 60;               // simulation steps per second
export const DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 3;           // 60 / 3 = 20 snapshots per second
export const INTERP_DELAY_TICKS = 6;       // remote players are drawn 100 ms in the past

export const ARENA_W = 2400;
export const ARENA_H = 2400;

export const PLAYER_RADIUS = 18;
export const MAX_SPEED = 330;              // px/s
export const ACCEL = 10;                   // velocity approach factor per second
export const DASH_SPEED = 950;
export const DASH_TICKS = 9;               // 150 ms of uncontrolled dash
export const DASH_COOLDOWN = 90;           // 1.5 s

export const FIRE_COOLDOWN = 8;            // ticks between shots (7.5 shots/s)
export const BULLET_SPEED = 1150;
export const BULLET_RADIUS = 4;
export const BULLET_LIFE = 66;             // ticks (1.1 s)
export const BULLET_DAMAGE = 18;
export const MUZZLE_OFFSET = 26;

export const MAX_HP = 100;
export const MAX_SHIELD = 50;
export const RESPAWN_TICKS = 180;          // 3 s
export const SPAWN_SHIELD_TICKS = 90;      // invulnerable after spawning
export const OVERDRIVE_TICKS = 360;        // 6 s of double fire rate

export const PICKUP_RADIUS = 22;
export const PICKUP = { HEALTH: 0, SHIELD: 1, OVERDRIVE: 2 };
export const PICKUP_RESPAWN = [12 * TICK_RATE, 25 * TICK_RATE, 25 * TICK_RATE];
export const HEALTH_AMOUNT = 40;

export const MAX_HUMANS_PER_ROOM = 8;
export const MIN_COMBATANTS = 4;           // bots fill a room up to this many

// Input bit flags (one byte per input).
export const BTN = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, FIRE: 16, DASH: 32 };

export const COLORS = [
  '#38f9ff', '#ff3dbb', '#a6ff3d', '#ffb13d',
  '#8a6bff', '#ff5c5c', '#3dffa8', '#fff25c',
];

export const NAME_MAX = 16;
