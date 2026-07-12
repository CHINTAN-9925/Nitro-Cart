/**
 * Verification harness for the SINGULARITY weapon + the Event Horizon arena.
 *
 * Drives the REAL server GameRoom headlessly (same pattern as eval-p3-full):
 *   A. Event Horizon map geometry sanity (spawns/pickups clear of obstacles,
 *      hazard zones where designed, colliders build, karts drive + ramp-jump).
 *   B. Singularity end-to-end: fire -> orb flies -> collapses on proximity ->
 *      vortex pulses damage + drags the victim inward -> expires -> owner safe.
 *   C. Wire round-trip for the new weapon byte.
 *
 * Run: npx tsx scripts/eval-singularity.ts
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  COMBAT,
  MAP_IDS,
  SIM_DT,
  WEAPON_STATS,
  WeaponType,
  buildStaticColliders,
  decodeSnapshot,
  encodeInput,
  encodeSnapshot,
  getMap,
  hazardAt,
  readTag,
  yawToQuat,
  type Vec3,
} from '@nitro-clash/shared';
import { GameRoom } from '../apps/game-server/src/GameRoom';
import { MatchController } from '../apps/game-server/src/MatchController';

let passed = 0;
let failed = 0;
const fails: string[] = [];
function check(id: string, ok: boolean, note = ''): void {
  if (ok) passed++;
  else {
    failed++;
    fails.push(`${id}: ${note}`);
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}${note ? '   ' + note : ''}`);
}

// ---- headless room helpers (mirrors eval-p3-full) ----
interface Sock {
  readyState: number;
  frames: { tag: number; buf: ArrayBuffer }[];
  send(buf: ArrayBuffer): void;
  close(): void;
}
function mockSock(): Sock {
  return {
    readyState: 1,
    frames: [],
    send(buf: ArrayBuffer) {
      this.frames.push({ tag: readTag(buf), buf });
    },
    close() {
      this.readyState = 3;
    },
  };
}

let V = 1_000_000;
const realNow = Date.now;

interface P {
  netId: number;
  body: RAPIER.RigidBody;
  health: number;
  weapon: WeaponType | null;
  ammo: number;
  dead: boolean;
}
type AnyRoom = GameRoom & {
  players: Map<Sock, P>;
  projectiles: Map<number, { type: WeaponType; position(): Vec3 }>;
  vortices: { position: Vec3 }[];
  match: MatchController;
  resetForNextMatch(): void;
};

function tick(room: AnyRoom): void {
  V += SIM_DT * 1000;
  room.tick();
}
function advance(room: AnyRoom, ms: number): void {
  for (let i = 0; i < Math.max(1, Math.round(ms / (SIM_DT * 1000))); i++) tick(room);
}
function playerOf(room: AnyRoom, netId: number): P {
  for (const p of room.players.values()) if (p.netId === netId) return p;
  throw new Error(`no netId ${netId}`);
}
function place(p: P, x: number, z: number, yaw: number): void {
  p.body.setTranslation({ x, y: 1, z }, true);
  p.body.setRotation(yawToQuat(yaw), true);
  p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
}
let seq = 0;
function input(room: AnyRoom, sock: Sock, fire: boolean, throttle = 0): void {
  room.handleMessage(
    sock,
    encodeInput({ seq: ++seq, timestamp: 0, throttle, steering: 0, brake: false, fire, aimAngle: 0 }),
  );
}
function newRoom(map: string): { room: AnyRoom; add(): Sock } {
  const room = new GameRoom({ map }) as AnyRoom;
  room.match = new MatchController(1, 0); // instant PLAYING
  return {
    room,
    add() {
      const s = mockSock();
      room.addPlayer(s);
      return s;
    },
  };
}

async function main(): Promise<void> {
  await RAPIER.init();
  Date.now = () => V;

  // ---------- A. Event Horizon map ----------
  const map = getMap('event_horizon');
  check('A1 map registered, appended LAST in MAP_IDS (wire mapIdx stability)',
    MAP_IDS[MAP_IDS.length - 1] === 'event_horizon');

  // Spawns/pickups must not intersect any obstacle/wall footprint (kart ~1.3u).
  const boxes = [...map.walls, ...map.obstacles];
  const clear = (x: number, z: number, margin: number) =>
    boxes.every((b) => {
      const [px, , pz] = b.position;
      const [sx, , sz] = b.size;
      return Math.abs(x - px) > sx / 2 + margin || Math.abs(z - pz) > sz / 2 + margin;
    });
  check('A2 all spawn points clear of geometry', map.spawnPoints.every((s) => clear(s.x, s.z, 0.9)));
  check('A3 all pickups clear of geometry', map.pickupSpawns.every((p) => clear(p.x, p.z, 0.7)));
  check('A4 core hazard live at centre', hazardAt(map, 0, 0.5, 0)?.dps === 32);
  check('A5 accretion ring live, weaker', hazardAt(map, 0, 0.5, -7)?.dps === 12);
  check('A6 spawns are hazard-free', map.spawnPoints.every((s) => hazardAt(map, s.x, 0.5, s.z) === null));

  // Colliders build + a kart can drive the arena and take the north ramp.
  {
    const { room, add } = newRoom('event_horizon');
    const s1 = add();
    tick(room); // -> PLAYING
    const p1 = playerOf(room, playersFirstNetId(room));
    place(p1, 0, -24, Math.PI); // forward = (-sin π, -cos π) = (0, +1): due south, into the ramp
    let peakY = 0;
    let maxZ = -24;
    for (let i = 0; i < 90; i++) {
      input(room, s1, false, 1);
      tick(room);
      const t = p1.body.translation();
      peakY = Math.max(peakY, t.y);
      maxZ = Math.max(maxZ, t.z);
    }
    check('A7 kart drives + launches off the horizon ramp', peakY > 1.6, `peakY=${peakY.toFixed(2)}`);
    check('A8 flight carries past the core line', maxZ > 0, `maxZ=${maxZ.toFixed(1)}`);
    check('A9 core DoT ticked during the crossing', p1.health < 100 && p1.health > 0, `hp=${p1.health.toFixed(0)}`);
  }

  // ---------- B. Singularity weapon ----------
  {
    const { room, add } = newRoom('scrapyard');
    const s1 = add();
    const s2 = add();
    tick(room);
    const ids = [...room.players.values()].map((p) => p.netId);
    const p1 = playerOf(room, ids[0]);
    const p2 = playerOf(room, ids[1]);
    // Clear of scrapyard's pickup spawns — standing on a crate would hand the
    // shooter a fresh random weapon the same tick it fires (B1 checks 'empty').
    place(p1, -26, 0, -Math.PI / 2); // forward = (+1, 0): facing p2
    place(p2, -14, 0, 0);
    p1.weapon = WeaponType.SINGULARITY;
    p1.ammo = WEAPON_STATS[WeaponType.SINGULARITY].ammo;

    input(room, s1, true);
    tick(room);
    const orb = [...room.projectiles.values()].find((pr) => pr.type === WeaponType.SINGULARITY);
    check('B1 fire spawns a singularity orb, consumes the crate', !!orb && p1.weapon === null);

    // Orb (speed 14) covers the ~11u to p2 in <1s, collapses on proximity.
    advance(room, 1000);
    check('B2 orb collapsed into a vortex', room.vortices.length === 1 && room.projectiles.size === 0);
    if (room.vortices.length === 0) throw new Error('no vortex — remaining B checks moot');
    const vortexPos = { ...room.vortices[0].position };
    const distAt = () => {
      const t = p2.body.translation();
      return Math.hypot(t.x - vortexPos.x, t.z - vortexPos.z);
    };

    // Nudge the victim toward the rim, then let the well work.
    const d0 = distAt();
    const hp0 = p2.health;
    advance(room, 1200);
    check('B3 vortex pulses damage the victim', p2.health < hp0, `hp ${hp0.toFixed(0)} -> ${p2.health.toFixed(0)}`);
    check('B4 victim dragged toward the well', distAt() < d0, `dist ${d0.toFixed(2)} -> ${distAt().toFixed(2)}`);
    check('B5 owner untouched by own well', p1.health === 100);

    advance(room, COMBAT.vortexDurationMs);
    check('B6 vortex evaporates after its lifetime', room.vortices.length === 0);
    check('B7 victim survived (area denial, not a one-shot)', !p2.dead && p2.health > 0, `hp=${p2.health.toFixed(0)}`);

    room.resetForNextMatch();
    check('B8 match reset clears vortices', room.vortices.length === 0);
  }

  // ---------- C. Wire round-trip ----------
  {
    const buf = encodeSnapshot({
      tick: 1,
      timestamp: V,
      players: [],
      projectiles: [
        { id: 7, ownerNetId: 1, type: WeaponType.SINGULARITY, position: { x: 1, y: 0.9, z: -2 } },
      ],
      pickups: [{ id: 0, active: true, weapon: WeaponType.SINGULARITY }],
    });
    const snap = decodeSnapshot(buf);
    check('C1 projectile weapon byte round-trips', snap.projectiles?.[0]?.type === WeaponType.SINGULARITY);
    check('C2 pickup weapon byte round-trips', snap.pickups?.[0]?.weapon === WeaponType.SINGULARITY);
    check('C3 stats table complete', WEAPON_STATS[WeaponType.SINGULARITY].ammo === 1);
  }

  Date.now = realNow;
  console.log(`\n${passed} passed, ${failed} failed`);
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
}

function playersFirstNetId(room: AnyRoom): number {
  return [...room.players.values()][0].netId;
}

main().catch((e) => {
  Date.now = realNow;
  console.error(e);
  process.exit(1);
});
