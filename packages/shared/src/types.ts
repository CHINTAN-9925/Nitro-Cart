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

export interface ArenaMap {
  name: string;
  size: [number, number];
  spawnPoints: SpawnPoint[];
  walls: MapBox[];
  obstacles: MapBox[];
  pickupSpawns: PickupSpawn[];
}
