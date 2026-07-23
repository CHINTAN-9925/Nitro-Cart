export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export interface PlayerInput {
  seq: number; // Sequence number for reconciliation
  timestamp: number; // Client timestamp
  throttle: number; // -1 to 1
  steering: number; // -1 to 1
  brake: boolean;
  fire: boolean;
  /** Unleash the style-meter ultimate (optional so pre-loop callers type-check). */
  ult?: boolean;
  aimAngle: number; // Radians, world-space
}

export enum WeaponType {
  MISSILE = 'missile',
  MACHINE_GUN = 'machine_gun',
  MINE = 'mine',
  SHIELD = 'shield',
  BOOST = 'boost',
  EMP = 'emp',
  LASER = 'laser',
  /** Gravity-well launcher: the orb collapses into a vortex that drags karts in. */
  SINGULARITY = 'singularity',
  /** The style-meter ultimate shockwave. Never in crates — earned, not found. */
  NOVA = 'nova',
  /** The Timebomb mode's bomb. Never in crates — kill-feed attribution only. */
  BOMB = 'bomb',
}

export interface PlayerState {
  id: string;
  position: Vec3;
  rotation: Quat;
  velocity: Vec3;
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  score: number;
  deaths: number;
  lastInputSeq: number; // Last processed input sequence
}

export interface ProjectileState {
  id: string;
  type: WeaponType;
  position: Vec3;
  velocity: Vec3;
  ownerId: string;
}

export interface PickupState {
  id: string;
  type: WeaponType;
  position: Vec3;
  active: boolean;
  respawnAt: number;
}

export interface GameSnapshot {
  tick: number;
  timestamp: number;
  players: PlayerState[];
  projectiles: ProjectileState[];
  pickups: PickupState[];
}

/** Server-authoritative match lifecycle phase (broadcast in MatchState). */
export enum MatchPhase {
  WAITING = 0, // filling the lobby
  COUNTDOWN = 1, // enough players — freeze + count down
  PLAYING = 2, // live combat
  ENDED = 3, // results screen
}

export enum MessageType {
  // Client -> Server
  JOIN = 'join',
  INPUT = 'input',
  LEAVE = 'leave',
  // Server -> Client
  SNAPSHOT = 'snapshot',
  PLAYER_JOINED = 'player_joined',
  PLAYER_LEFT = 'player_left',
  MATCH_START = 'match_start',
  MATCH_END = 'match_end',
  HIT_CONFIRM = 'hit_confirm',
  DEATH = 'death',
  RESPAWN = 'respawn',
  PICKUP_COLLECTED = 'pickup_collected',
}

// ---- Map data (used by the arena loader) ----

export interface SpawnPoint {
  x: number;
  z: number;
  angle: number; // degrees
}

export interface MapBox {
  type: 'box' | 'ramp';
  position: [number, number, number];
  size: [number, number, number];
  angle?: number; // ramp incline in degrees
}

export interface PickupSpawn {
  x: number;
  z: number;
}

/**
 * An environmental hazard volume (Phase 5). Rendered by the client as a
 * danger-tinted region and built as a Rapier SENSOR on the server, which applies
 * the effect authoritatively to any kart inside it:
 *   - `dot`  — damage-over-time at `dps` HP/second (lava, danger zone)
 *   - `kill` — instant elimination on contact (water, the void off a platform)
 */
export interface MapHazard {
  kind: 'dot' | 'kill';
  position: [number, number, number];
  size: [number, number, number];
  /** HP/second for `dot` hazards (ignored for `kill`). */
  dps?: number;
}

/**
 * Decorative scenery (visual-beauty pass). Placed on the ground at (x, z).
 * SOLID kinds (tree/pine/palm/rock/crystal/pillar) get a small shared cylinder
 * collider so the server and client agree that you can't drive through a tree
 * trunk; soft kinds (lamp/bush) are forgiving drive-through dressing. Visuals
 * live entirely in the client's ArenaLoader.
 */
export type DecorKind =
  | 'tree'
  | 'pine'
  | 'palm'
  | 'rock'
  | 'crystal'
  | 'lamp'
  | 'bush'
  | 'pillar';

export interface MapDecor {
  kind: DecorKind;
  position: [number, number]; // x, z — y always sits on the ground
  /** Uniform scale multiplier (default 1). Also scales the collider. */
  scale?: number;
}

/**
 * Optional per-map look, as CSS hex strings ("#1e2836") straight from the map
 * JSON. Purely cosmetic — only the client reads it (arena materials, sky/fog,
 * menu minimap previews); missing fields fall back to the classic palette.
 */
export interface MapTheme {
  sky?: string;
  ground?: string;
  grid?: string;
  wall?: string;
  obstacle?: string;
  ramp?: string;
  /** Highlight color for pickup markers / UI flourishes. */
  accent?: string;
}

export interface ArenaMap {
  name: string;
  /** One-line flavor/strategy blurb for the map picker. */
  description?: string;
  size: [number, number];
  theme?: MapTheme;
  spawnPoints: SpawnPoint[];
  walls: MapBox[];
  obstacles: MapBox[];
  pickupSpawns: PickupSpawn[];
  /** Optional environmental hazards (Phase 5); absent on the Phase-1 arena. */
  hazards?: MapHazard[];
  /** Optional scenery (trees, rocks, lamps…). Solid kinds collide — see MapDecor. */
  decor?: MapDecor[];
}
