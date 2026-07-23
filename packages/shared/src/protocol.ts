import { WeaponType, MatchPhase } from './types';
import type { PlayerInput, Vec3 } from './types';
import type { GameModeId, Team } from './modes';

/**
 * Binary wire protocol. All networking runs over this — there is no JSON in the
 * per-tick hot path. Every frame is a single ArrayBuffer whose first byte is a
 * MsgTag, so multiple message kinds share one binary channel.
 *
 * NOTE: `packages/shared/schemas/snapshot.fbs` is the schema-of-record. This
 * module is a hand-written codec of exactly that shape (the project's toolchain
 * has no `flatc`; a hand-rolled DataView codec is smaller to ship and needs no
 * native build step). Keep the two in sync if the schema changes.
 *
 * Little-endian throughout. Player identity on the wire is a 1-byte `netId`
 * (assigned at join and resolved to the UUID via PLAYER_JOINED) — sending the
 * 36-char UUID per player per snapshot would blow the bandwidth budget.
 */
export enum MsgTag {
  Input = 1, // client -> server
  Snapshot = 2, // server -> client
  PlayerJoined = 3, // server -> client
  PlayerLeft = 4, // server -> client
  // Phase 3 combat events (server -> client). Continuous state stays in the
  // Snapshot; these one-off frames carry transient combat moments.
  HitConfirm = 5,
  ShotFired = 6,
  Death = 7,
  Respawn = 8,
  PickupCollected = 9,
  MatchState = 10,
  MatchEnd = 11,
  // Phase 5: mode-specific objective state (team scores, flags, hill, safe-zone),
  // broadcast alongside the Snapshot at the snapshot rate.
  Objective = 12,
  // Loops update: a Nitro Nova ultimate detonated (one-off FX moment).
  Nova = 13,
}

// Per-player status bits (WirePlayer.status), so the HUD + remote FX can reflect
// combat state that isn't otherwise on the wire.
export const STATUS_SHIELDED = 1 << 0;
export const STATUS_BOOSTING = 1 << 1;
export const STATUS_STUNNED = 1 << 2;
export const STATUS_DEAD = 1 << 3;
// Bits 4–5: killstreak heat tier (0–3). Client predicts the heat speed bonus
// from these, so they must ride every snapshot like the boost bit does.
export const STATUS_HEAT_SHIFT = 4;
export const STATUS_HEAT_MASK = 0b11 << STATUS_HEAT_SHIFT;
/** Style meter is full — the ultimate is armed. */
export const STATUS_NOVA_READY = 1 << 6;

/** Heat tier (0–3) packed in a status byte. */
export function heatFromStatus(status: number): number {
  return (status & STATUS_HEAT_MASK) >> STATUS_HEAT_SHIFT;
}

// Input flag bits.
const FLAG_BRAKE = 1 << 0;
const FLAG_FIRE = 1 << 1;
const FLAG_ULT = 1 << 2;

// Fixed byte sizes.
const INPUT_BYTES = 18;
const SNAPSHOT_HEADER_BYTES = 14; // tag(1) + tick(4) + timestamp(8) + count(1)
const PLAYER_BYTES = 29; // quantized (P2:26; +1 status P3; +1 team P5; +1 style)
const PROJECTILE_BYTES = 10; // id(2)+owner(1)+type(1)+pos(6) — position-only; the
// client interpolates between snapshots (dropping velocity keeps 8-player combat
// with many projectiles/mines inside the ≤5 KB/s bandwidth budget).
const PICKUP_BYTES = 3; // id(1)+active(1)+weapon(1); position derived from map
const DIR_SCALE = 10000; // unit-vector components -> int16

// Fixed-point scales keep the snapshot inside the bandwidth budget while staying
// far more precise than the reconciliation thresholds (~0.004m vs 0.05m).
const POS_SCALE = 256; // ±128 units, ~0.004 precision
const VEL_SCALE = 1024; // ±32 u/s, ~0.001 precision
const YAW_SCALE = 10430; // ±π maps to ~±32767 (int16)

// Stable weapon ordering for the 1-byte weapon field (255 = none). Append-only:
// existing indices are what shipped clients decode.
const WEAPON_ORDER: WeaponType[] = [
  WeaponType.MISSILE,
  WeaponType.MACHINE_GUN,
  WeaponType.MINE,
  WeaponType.SHIELD,
  WeaponType.BOOST,
  WeaponType.EMP,
  WeaponType.LASER,
  WeaponType.SINGULARITY,
  WeaponType.NOVA,
  WeaponType.BOMB,
];

export interface WirePlayer {
  netId: number;
  position: Vec3;
  yaw: number;
  velocity: Vec3;
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  score: number;
  deaths: number;
  lastInputSeq: number;
  /** STATUS_* bitfield (shielded/boosting/stunned/dead). Optional for P2 callers. */
  status?: number;
  /** Team id (0=none/FFA, 1=red, 2=blue). Optional for pre-P5 callers. */
  team?: number;
  /** Style meter 0–100 (ultimate charge). Optional for pre-loop callers. */
  style?: number;
}

export interface WireProjectile {
  id: number; // uint16, server-assigned
  ownerNetId: number;
  type: WeaponType;
  position: Vec3;
}

export interface WirePickup {
  id: number; // index into the map's pickupSpawns (position is derived client-side)
  active: boolean;
  weapon: WeaponType | null; // what an active crate is currently offering (if fixed)
}

export interface WireSnapshot {
  tick: number;
  timestamp: number;
  players: WirePlayer[];
  /** Optional so Phase 2 constructors still type-check; encode defaults to []. */
  projectiles?: WireProjectile[];
  pickups?: WirePickup[];
}

// ---- Combat event payloads ----

export interface HitConfirmMsg {
  victimNetId: number;
  damage: number;
  /** Knockback/impact direction (unit, XZ) for client FX. */
  dirX: number;
  dirZ: number;
}

export interface ShotFiredMsg {
  shooterNetId: number;
  didHit: boolean;
  origin: Vec3;
  end: Vec3;
}

export interface DeathMsg {
  victimNetId: number;
  killerNetId: number | null;
  killerScore: number;
  /** What dealt the killing blow (null = environment/hazard/ram-less causes). */
  weapon: WeaponType | null;
}

export interface RespawnMsg {
  netId: number;
  position: Vec3;
  yaw: number;
}

export interface PickupCollectedMsg {
  pickupId: number;
  netId: number;
  weapon: WeaponType;
}

export interface MatchStateMsg {
  phase: MatchPhase;
  /** Milliseconds remaining in the current phase (0 when not time-bound). */
  clockMs: number;
}

export interface MatchResultEntry {
  netId: number;
  score: number;
  kills: number;
  deaths: number;
}

export interface MatchEndMsg {
  results: MatchResultEntry[]; // pre-sorted by rank
}

export interface JoinInfo {
  netId: number;
  isYou: boolean;
  spawn: Vec3;
  yaw: number;
  id: string;
  /** Index into MAP_IDS of the arena this room simulates. The server is
   *  authoritative over the map; the client must load exactly this arena or
   *  its local collision geometry desyncs from the server's. */
  mapIdx?: number;
}

const enc = new TextEncoder();
const dec = new TextDecoder();

/** First byte of any frame. */
export function readTag(buf: ArrayBuffer): MsgTag {
  return new DataView(buf).getUint8(0) as MsgTag;
}

// ---- INPUT (client -> server) ----

export function encodeInput(input: PlayerInput): ArrayBuffer {
  const buf = new ArrayBuffer(INPUT_BYTES);
  const dv = new DataView(buf);
  dv.setUint8(0, MsgTag.Input);
  dv.setUint32(1, input.seq >>> 0, true);
  dv.setFloat32(5, input.throttle, true);
  dv.setFloat32(9, input.steering, true);
  dv.setFloat32(13, input.aimAngle, true);
  let flags = 0;
  if (input.brake) flags |= FLAG_BRAKE;
  if (input.fire) flags |= FLAG_FIRE;
  if (input.ult) flags |= FLAG_ULT;
  dv.setUint8(17, flags);
  return buf;
}

export function decodeInput(buf: ArrayBuffer): PlayerInput {
  const dv = new DataView(buf);
  const flags = dv.getUint8(17);
  return {
    seq: dv.getUint32(1, true),
    timestamp: 0, // server does not need the client clock
    throttle: dv.getFloat32(5, true),
    steering: dv.getFloat32(9, true),
    aimAngle: dv.getFloat32(13, true),
    brake: (flags & FLAG_BRAKE) !== 0,
    fire: (flags & FLAG_FIRE) !== 0,
    ult: (flags & FLAG_ULT) !== 0,
  };
}

// ---- SNAPSHOT (server -> client) ----

export function encodeSnapshot(snap: WireSnapshot): ArrayBuffer {
  const projectiles = snap.projectiles ?? [];
  const pickups = snap.pickups ?? [];
  const total =
    SNAPSHOT_HEADER_BYTES +
    snap.players.length * PLAYER_BYTES +
    1 +
    projectiles.length * PROJECTILE_BYTES +
    1 +
    pickups.length * PICKUP_BYTES;
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  dv.setUint8(0, MsgTag.Snapshot);
  dv.setUint32(1, snap.tick >>> 0, true);
  dv.setFloat64(5, snap.timestamp, true);
  dv.setUint8(13, snap.players.length);

  let o = SNAPSHOT_HEADER_BYTES;
  for (const p of snap.players) {
    dv.setUint8(o, p.netId);
    dv.setInt16(o + 1, q(p.position.x, POS_SCALE), true);
    dv.setInt16(o + 3, q(p.position.y, POS_SCALE), true);
    dv.setInt16(o + 5, q(p.position.z, POS_SCALE), true);
    dv.setInt16(o + 7, q(wrapYaw(p.yaw), YAW_SCALE), true);
    dv.setInt16(o + 9, q(p.velocity.x, VEL_SCALE), true);
    dv.setInt16(o + 11, q(p.velocity.y, VEL_SCALE), true);
    dv.setInt16(o + 13, q(p.velocity.z, VEL_SCALE), true);
    dv.setUint8(o + 15, clampByte(p.health));
    dv.setUint8(o + 16, p.weapon === null ? 255 : WEAPON_ORDER.indexOf(p.weapon));
    dv.setUint8(o + 17, clampByte(p.ammo));
    dv.setUint16(o + 18, p.score & 0xffff, true);
    dv.setUint16(o + 20, p.deaths & 0xffff, true);
    dv.setUint32(o + 22, p.lastInputSeq >>> 0, true);
    dv.setUint8(o + 26, (p.status ?? 0) & 0xff);
    dv.setUint8(o + 27, (p.team ?? 0) & 0xff);
    dv.setUint8(o + 28, clampByte(p.style ?? 0));
    o += PLAYER_BYTES;
  }

  dv.setUint8(o, projectiles.length);
  o += 1;
  for (const pr of projectiles) {
    dv.setUint16(o, pr.id & 0xffff, true);
    dv.setUint8(o + 2, pr.ownerNetId);
    dv.setUint8(o + 3, WEAPON_ORDER.indexOf(pr.type));
    dv.setInt16(o + 4, q(pr.position.x, POS_SCALE), true);
    dv.setInt16(o + 6, q(pr.position.y, POS_SCALE), true);
    dv.setInt16(o + 8, q(pr.position.z, POS_SCALE), true);
    o += PROJECTILE_BYTES;
  }

  dv.setUint8(o, pickups.length);
  o += 1;
  for (const pk of pickups) {
    dv.setUint8(o, pk.id & 0xff);
    dv.setUint8(o + 1, pk.active ? 1 : 0);
    dv.setUint8(o + 2, pk.weapon === null ? 255 : WEAPON_ORDER.indexOf(pk.weapon));
    o += PICKUP_BYTES;
  }
  return buf;
}

export function decodeSnapshot(buf: ArrayBuffer): WireSnapshot {
  const dv = new DataView(buf);
  const tick = dv.getUint32(1, true);
  const timestamp = dv.getFloat64(5, true);
  const count = dv.getUint8(13);

  const players: WirePlayer[] = [];
  let o = SNAPSHOT_HEADER_BYTES;
  for (let i = 0; i < count; i++) {
    const weaponByte = dv.getUint8(o + 16);
    players.push({
      netId: dv.getUint8(o),
      position: {
        x: dv.getInt16(o + 1, true) / POS_SCALE,
        y: dv.getInt16(o + 3, true) / POS_SCALE,
        z: dv.getInt16(o + 5, true) / POS_SCALE,
      },
      yaw: dv.getInt16(o + 7, true) / YAW_SCALE,
      velocity: {
        x: dv.getInt16(o + 9, true) / VEL_SCALE,
        y: dv.getInt16(o + 11, true) / VEL_SCALE,
        z: dv.getInt16(o + 13, true) / VEL_SCALE,
      },
      health: dv.getUint8(o + 15),
      weapon: weaponByte === 255 ? null : WEAPON_ORDER[weaponByte] ?? null,
      ammo: dv.getUint8(o + 17),
      score: dv.getUint16(o + 18, true),
      deaths: dv.getUint16(o + 20, true),
      lastInputSeq: dv.getUint32(o + 22, true),
      status: dv.getUint8(o + 26),
      team: dv.getUint8(o + 27),
      style: dv.getUint8(o + 28),
    });
    o += PLAYER_BYTES;
  }

  const projectiles: WireProjectile[] = [];
  const projCount = dv.getUint8(o);
  o += 1;
  for (let i = 0; i < projCount; i++) {
    projectiles.push({
      id: dv.getUint16(o, true),
      ownerNetId: dv.getUint8(o + 2),
      type: WEAPON_ORDER[dv.getUint8(o + 3)] ?? WeaponType.MISSILE,
      position: {
        x: dv.getInt16(o + 4, true) / POS_SCALE,
        y: dv.getInt16(o + 6, true) / POS_SCALE,
        z: dv.getInt16(o + 8, true) / POS_SCALE,
      },
    });
    o += PROJECTILE_BYTES;
  }

  const pickups: WirePickup[] = [];
  const pickupCount = dv.getUint8(o);
  o += 1;
  for (let i = 0; i < pickupCount; i++) {
    const wByte = dv.getUint8(o + 2);
    pickups.push({
      id: dv.getUint8(o),
      active: dv.getUint8(o + 1) === 1,
      weapon: wByte === 255 ? null : WEAPON_ORDER[wByte] ?? null,
    });
    o += PICKUP_BYTES;
  }

  return { tick, timestamp, players, projectiles, pickups };
}

// ---- PLAYER_JOINED (server -> client) ----

export function encodePlayerJoined(info: JoinInfo): ArrayBuffer {
  const idBytes = enc.encode(info.id);
  const buf = new ArrayBuffer(21 + idBytes.length);
  const dv = new DataView(buf);
  dv.setUint8(0, MsgTag.PlayerJoined);
  dv.setUint8(1, info.netId);
  dv.setUint8(2, info.isYou ? 1 : 0);
  dv.setFloat32(3, info.spawn.x, true);
  dv.setFloat32(7, info.spawn.y, true);
  dv.setFloat32(11, info.spawn.z, true);
  dv.setFloat32(15, info.yaw, true);
  dv.setUint8(19, info.mapIdx ?? 0);
  dv.setUint8(20, idBytes.length);
  new Uint8Array(buf, 21).set(idBytes);
  return buf;
}

export function decodePlayerJoined(buf: ArrayBuffer): JoinInfo {
  const dv = new DataView(buf);
  const idLen = dv.getUint8(20);
  const id = dec.decode(new Uint8Array(buf, 21, idLen));
  return {
    netId: dv.getUint8(1),
    isYou: dv.getUint8(2) === 1,
    spawn: { x: dv.getFloat32(3, true), y: dv.getFloat32(7, true), z: dv.getFloat32(11, true) },
    yaw: dv.getFloat32(15, true),
    id,
    mapIdx: dv.getUint8(19),
  };
}

// ---- PLAYER_LEFT (server -> client) ----

export function encodePlayerLeft(netId: number): ArrayBuffer {
  const buf = new ArrayBuffer(2);
  const dv = new DataView(buf);
  dv.setUint8(0, MsgTag.PlayerLeft);
  dv.setUint8(1, netId);
  return buf;
}

export function decodePlayerLeft(buf: ArrayBuffer): number {
  return new DataView(buf).getUint8(1);
}

// ---- COMBAT EVENT FRAMES (server -> client) ----

export function encodeHitConfirm(m: HitConfirmMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(7));
  dv.setUint8(0, MsgTag.HitConfirm);
  dv.setUint8(1, m.victimNetId);
  dv.setUint8(2, clampByte(m.damage));
  dv.setInt16(3, q(m.dirX, DIR_SCALE), true);
  dv.setInt16(5, q(m.dirZ, DIR_SCALE), true);
  return dv.buffer;
}

export function decodeHitConfirm(buf: ArrayBuffer): HitConfirmMsg {
  const dv = new DataView(buf);
  return {
    victimNetId: dv.getUint8(1),
    damage: dv.getUint8(2),
    dirX: dv.getInt16(3, true) / DIR_SCALE,
    dirZ: dv.getInt16(5, true) / DIR_SCALE,
  };
}

export function encodeShotFired(m: ShotFiredMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(15));
  dv.setUint8(0, MsgTag.ShotFired);
  dv.setUint8(1, m.shooterNetId);
  dv.setUint8(2, m.didHit ? 1 : 0);
  dv.setInt16(3, q(m.origin.x, POS_SCALE), true);
  dv.setInt16(5, q(m.origin.y, POS_SCALE), true);
  dv.setInt16(7, q(m.origin.z, POS_SCALE), true);
  dv.setInt16(9, q(m.end.x, POS_SCALE), true);
  dv.setInt16(11, q(m.end.y, POS_SCALE), true);
  dv.setInt16(13, q(m.end.z, POS_SCALE), true);
  return dv.buffer;
}

export function decodeShotFired(buf: ArrayBuffer): ShotFiredMsg {
  const dv = new DataView(buf);
  return {
    shooterNetId: dv.getUint8(1),
    didHit: dv.getUint8(2) === 1,
    origin: {
      x: dv.getInt16(3, true) / POS_SCALE,
      y: dv.getInt16(5, true) / POS_SCALE,
      z: dv.getInt16(7, true) / POS_SCALE,
    },
    end: {
      x: dv.getInt16(9, true) / POS_SCALE,
      y: dv.getInt16(11, true) / POS_SCALE,
      z: dv.getInt16(13, true) / POS_SCALE,
    },
  };
}

export function encodeDeath(m: DeathMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(6));
  dv.setUint8(0, MsgTag.Death);
  dv.setUint8(1, m.victimNetId);
  dv.setUint8(2, m.killerNetId === null ? 255 : m.killerNetId);
  dv.setUint16(3, m.killerScore & 0xffff, true);
  dv.setUint8(5, m.weapon === null ? 255 : WEAPON_ORDER.indexOf(m.weapon));
  return dv.buffer;
}

export function decodeDeath(buf: ArrayBuffer): DeathMsg {
  const dv = new DataView(buf);
  const killer = dv.getUint8(2);
  // Appended field: tolerate 5-byte frames from older peers (weapon = null).
  const wByte = buf.byteLength > 5 ? dv.getUint8(5) : 255;
  return {
    victimNetId: dv.getUint8(1),
    killerNetId: killer === 255 ? null : killer,
    killerScore: dv.getUint16(3, true),
    weapon: wByte === 255 ? null : WEAPON_ORDER[wByte] ?? null,
  };
}

export function encodeRespawn(m: RespawnMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(18));
  dv.setUint8(0, MsgTag.Respawn);
  dv.setUint8(1, m.netId);
  dv.setFloat32(2, m.position.x, true);
  dv.setFloat32(6, m.position.y, true);
  dv.setFloat32(10, m.position.z, true);
  dv.setFloat32(14, m.yaw, true);
  return dv.buffer;
}

export function decodeRespawn(buf: ArrayBuffer): RespawnMsg {
  const dv = new DataView(buf);
  return {
    netId: dv.getUint8(1),
    position: {
      x: dv.getFloat32(2, true),
      y: dv.getFloat32(6, true),
      z: dv.getFloat32(10, true),
    },
    yaw: dv.getFloat32(14, true),
  };
}

export function encodePickupCollected(m: PickupCollectedMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setUint8(0, MsgTag.PickupCollected);
  dv.setUint8(1, m.pickupId & 0xff);
  dv.setUint8(2, m.netId);
  dv.setUint8(3, WEAPON_ORDER.indexOf(m.weapon));
  return dv.buffer;
}

export function decodePickupCollected(buf: ArrayBuffer): PickupCollectedMsg {
  const dv = new DataView(buf);
  return {
    pickupId: dv.getUint8(1),
    netId: dv.getUint8(2),
    weapon: WEAPON_ORDER[dv.getUint8(3)] ?? WeaponType.MISSILE,
  };
}

export function encodeMatchState(m: MatchStateMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(6));
  dv.setUint8(0, MsgTag.MatchState);
  dv.setUint8(1, m.phase);
  dv.setUint32(2, Math.max(0, Math.round(m.clockMs)) >>> 0, true);
  return dv.buffer;
}

export function decodeMatchState(buf: ArrayBuffer): MatchStateMsg {
  const dv = new DataView(buf);
  return { phase: dv.getUint8(1) as MatchPhase, clockMs: dv.getUint32(2, true) };
}

export function encodeMatchEnd(m: MatchEndMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(2 + m.results.length * 7));
  dv.setUint8(0, MsgTag.MatchEnd);
  dv.setUint8(1, m.results.length);
  let o = 2;
  for (const r of m.results) {
    dv.setUint8(o, r.netId);
    dv.setInt16(o + 1, r.score, true);
    dv.setInt16(o + 3, r.kills, true);
    dv.setInt16(o + 5, r.deaths, true);
    o += 7;
  }
  return dv.buffer;
}

export function decodeMatchEnd(buf: ArrayBuffer): MatchEndMsg {
  const dv = new DataView(buf);
  const count = dv.getUint8(1);
  const results: MatchResultEntry[] = [];
  let o = 2;
  for (let i = 0; i < count; i++) {
    results.push({
      netId: dv.getUint8(o),
      score: dv.getInt16(o + 1, true),
      kills: dv.getInt16(o + 3, true),
      deaths: dv.getInt16(o + 5, true),
    });
    o += 7;
  }
  return { results };
}

// ---- NOVA (server -> client): an ultimate detonated ----

export interface NovaMsg {
  netId: number; // who unleashed it
  position: Vec3; // blast centre (x/z meaningful)
}

export function encodeNova(m: NovaMsg): ArrayBuffer {
  const dv = new DataView(new ArrayBuffer(8));
  dv.setUint8(0, MsgTag.Nova);
  dv.setUint8(1, m.netId);
  dv.setInt16(2, q(m.position.x, POS_SCALE), true);
  dv.setInt16(4, q(m.position.y, POS_SCALE), true);
  dv.setInt16(6, q(m.position.z, POS_SCALE), true);
  return dv.buffer;
}

export function decodeNova(buf: ArrayBuffer): NovaMsg {
  const dv = new DataView(buf);
  return {
    netId: dv.getUint8(1),
    position: {
      x: dv.getInt16(2, true) / POS_SCALE,
      y: dv.getInt16(4, true) / POS_SCALE,
      z: dv.getInt16(6, true) / POS_SCALE,
    },
  };
}

// ---- OBJECTIVE (server -> client, Phase 5) ----

/** One CTF flag's live state. */
export interface FlagState {
  team: Team; // which base this flag belongs to (1=red, 2=blue)
  carrierNetId: number | null; // netId carrying it, or null when uncarried
  position: Vec3; // current world position (x/z meaningful)
  atHome: boolean; // resting at its own base
}

/** Mode-specific objective state carried by the Objective frame. */
export interface ObjectiveState {
  mode: GameModeId;
  /** [red, blue] — TDM/CTF. */
  teamScores?: [number, number];
  /** CTF flags. */
  flags?: FlagState[];
  /** KotH control zone; `controller` is a netId (255 = none/contested). */
  hill?: { position: Vec3; radius: number; controller: number };
  /** Battle-royale safe-zone radius (units). */
  safeRadius?: number;
  /** Timebomb: who carries it (255 = unarmed) + fuse left (0 while unarmed). */
  bomb?: { carrierNetId: number; fuseRemainingMs: number };
}

// Byte index of each mode on the wire. Append-only to stay backward compatible.
const MODE_ORDER: GameModeId[] = ['ffa', 'tdm', 'ctf', 'koth', 'br', 'bomb'];
const RADIUS_SCALE = 256;

export function encodeObjective(o: ObjectiveState): ArrayBuffer {
  const flags = o.flags ?? [];
  let size = 2; // tag + mode
  switch (o.mode) {
    case 'tdm':
      size += 4;
      break;
    case 'ctf':
      size += 4 + 1 + flags.length * 7;
      break;
    case 'koth':
      size += 6;
      break;
    case 'br':
      size += 2;
      break;
    case 'bomb':
      size += 3;
      break;
    case 'ffa':
      break;
  }
  const dv = new DataView(new ArrayBuffer(size));
  dv.setUint8(0, MsgTag.Objective);
  dv.setUint8(1, MODE_ORDER.indexOf(o.mode));
  let p = 2;
  if (o.mode === 'tdm' || o.mode === 'ctf') {
    dv.setInt16(p, o.teamScores?.[0] ?? 0, true);
    dv.setInt16(p + 2, o.teamScores?.[1] ?? 0, true);
    p += 4;
  }
  if (o.mode === 'ctf') {
    dv.setUint8(p, flags.length);
    p += 1;
    for (const f of flags) {
      dv.setUint8(p, f.team);
      dv.setUint8(p + 1, f.carrierNetId === null ? 255 : f.carrierNetId);
      dv.setInt16(p + 2, q(f.position.x, POS_SCALE), true);
      dv.setInt16(p + 4, q(f.position.z, POS_SCALE), true);
      dv.setUint8(p + 6, f.atHome ? 1 : 0);
      p += 7;
    }
  }
  if (o.mode === 'koth') {
    const h = o.hill;
    dv.setInt16(p, q(h?.position.x ?? 0, POS_SCALE), true);
    dv.setInt16(p + 2, q(h?.position.z ?? 0, POS_SCALE), true);
    dv.setUint8(p + 4, clampByte(h?.radius ?? 0));
    dv.setUint8(p + 5, h?.controller ?? 255);
    p += 6;
  }
  if (o.mode === 'br') {
    dv.setInt16(p, q(o.safeRadius ?? 0, RADIUS_SCALE), true);
    p += 2;
  }
  if (o.mode === 'bomb') {
    dv.setUint8(p, o.bomb?.carrierNetId ?? 255);
    dv.setUint16(p + 1, Math.max(0, Math.min(0xffff, Math.round(o.bomb?.fuseRemainingMs ?? 0))), true);
    p += 3;
  }
  return dv.buffer;
}

export function decodeObjective(buf: ArrayBuffer): ObjectiveState {
  const dv = new DataView(buf);
  const mode = MODE_ORDER[dv.getUint8(1)] ?? 'ffa';
  const out: ObjectiveState = { mode };
  let p = 2;
  if (mode === 'tdm' || mode === 'ctf') {
    out.teamScores = [dv.getInt16(p, true), dv.getInt16(p + 2, true)];
    p += 4;
  }
  if (mode === 'ctf') {
    const n = dv.getUint8(p);
    p += 1;
    const flags: FlagState[] = [];
    for (let i = 0; i < n; i++) {
      const carrier = dv.getUint8(p + 1);
      flags.push({
        team: dv.getUint8(p) as Team,
        carrierNetId: carrier === 255 ? null : carrier,
        position: { x: dv.getInt16(p + 2, true) / POS_SCALE, y: 0, z: dv.getInt16(p + 4, true) / POS_SCALE },
        atHome: dv.getUint8(p + 6) === 1,
      });
      p += 7;
    }
    out.flags = flags;
  }
  if (mode === 'koth') {
    out.hill = {
      position: { x: dv.getInt16(p, true) / POS_SCALE, y: 0, z: dv.getInt16(p + 2, true) / POS_SCALE },
      radius: dv.getUint8(p + 4),
      controller: dv.getUint8(p + 5),
    };
    p += 6;
  }
  if (mode === 'br') {
    out.safeRadius = dv.getInt16(p, true) / RADIUS_SCALE;
    p += 2;
  }
  if (mode === 'bomb') {
    out.bomb = { carrierNetId: dv.getUint8(p), fuseRemainingMs: dv.getUint16(p + 1, true) };
    p += 3;
  }
  return out;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

/** Quantize a float to a clamped int16 fixed-point value. */
function q(n: number, scale: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(n * scale)));
}

/** Wrap an angle into (-π, π] so YAW_SCALE quantization never clamps it —
 *  a clamped yaw silently rotates the decoded heading (up to 180°). */
function wrapYaw(a: number): number {
  const t = a % (2 * Math.PI);
  return t > Math.PI ? t - 2 * Math.PI : t <= -Math.PI ? t + 2 * Math.PI : t;
}
