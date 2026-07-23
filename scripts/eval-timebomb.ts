/**
 * Verification harness for TIMEBOMB (detonation tag) — mode id 'bomb'.
 *
 * Drives the REAL server GameRoom headlessly (same pattern as eval-loops):
 *   A. Wire round-trips (bomb objective payload, BOMB weapon index).
 *   B. Arming (only once PLAYING + 2 live karts; fuse counts down).
 *   C. Passing (ram transfer, tag-back immunity, fuse NEVER resets).
 *   D. Detonation (carrier dies with a BOMB kill-feed chip, blast splash with
 *      falloff, survivors score, re-arm on a survivor, carrier respawns).
 *   E. Carrier lost to combat -> fizzle + re-arm.
 *   F. Reset clears all mode state.
 *
 * Run: npx tsx scripts/eval-timebomb.ts
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  BOMB,
  MODE_CONFIG,
  RESPAWN_MS,
  SIM_DT,
  WeaponType,
  decodeDeath,
  decodeObjective,
  encodeInput,
  encodeObjective,
  isGameModeId,
  readTag,
  yawToQuat,
  MsgTag,
  type ObjectiveState,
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

// ---- headless room helpers (eval-loops pattern) ----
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
  score: number;
  kills: number;
  dead: boolean;
}
type AnyRoom = GameRoom & {
  players: Map<Sock, P>;
  match: MatchController;
  ctx: unknown;
  mode: { objectiveWire(ctx: unknown, now: number): ObjectiveState | null; reset(ctx: unknown): void };
  applyDamage(a: P | null, v: P, amt: number, dir: Vec3, now: number, w?: WeaponType | null): void;
};

function tick(room: AnyRoom): void {
  V += SIM_DT * 1000;
  room.tick();
}
function advance(room: AnyRoom, ms: number): void {
  for (let i = 0; i < Math.max(1, Math.round(ms / (SIM_DT * 1000))); i++) tick(room);
}
function reachPlaying(room: AnyRoom): void {
  for (let i = 0; i < 6 && !room.match.isPlaying; i++) tick(room);
}
function playerOf(room: AnyRoom, netId: number): P {
  for (const p of room.players.values()) if (p.netId === netId) return p;
  throw new Error(`no netId ${netId}`);
}
function place(p: P, x: number, z: number, y = 1): void {
  p.body.setTranslation({ x, y, z }, true);
  p.body.setRotation(yawToQuat(0), true);
  p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
}
let seq = 0;
function idleInput(room: AnyRoom, sock: Sock): void {
  room.handleMessage(
    sock,
    encodeInput({ seq: ++seq, timestamp: 0, throttle: 0, steering: 0, brake: false, fire: false, aimAngle: 0 }),
  );
}
function newRoom(players: number): { room: AnyRoom; socks: Sock[] } {
  const room = new GameRoom({ mode: 'bomb', map: 'scrapyard' }) as AnyRoom;
  room.match = new MatchController(1, 0);
  const socks: Sock[] = [];
  for (let i = 0; i < players; i++) {
    const s = mockSock();
    room.addPlayer(s);
    socks.push(s);
  }
  return { room, socks };
}
function objective(room: AnyRoom): ObjectiveState {
  const o = room.mode.objectiveWire(room.ctx, V);
  if (!o) throw new Error('bomb mode must always emit an objective');
  return o;
}
function carrierOf(room: AnyRoom): number | null {
  const c = objective(room).bomb!.carrierNetId;
  return c === 255 ? null : c;
}
function fuseOf(room: AnyRoom): number {
  return objective(room).bomb!.fuseRemainingMs;
}
/** Spread everyone far apart so no accidental passes happen. */
function scatter(room: AnyRoom, ids: number[]): void {
  const spots: [number, number][] = [
    [0, 0],
    [20, 0],
    [20, 10],
    [5, 0],
  ];
  ids.forEach((id, i) => place(playerOf(room, id), spots[i][0], spots[i][1]));
}

async function main(): Promise<void> {
  await RAPIER.init();
  Date.now = () => V;

  // ---------- A. Wire round-trips ----------
  {
    const o = decodeObjective(encodeObjective({ mode: 'bomb', bomb: { carrierNetId: 3, fuseRemainingMs: 12_345 } }));
    check('A1 bomb objective round-trips', o.mode === 'bomb' && o.bomb!.carrierNetId === 3 && o.bomb!.fuseRemainingMs === 12_345);
    const o2 = decodeObjective(encodeObjective({ mode: 'bomb', bomb: { carrierNetId: 255, fuseRemainingMs: 0 } }));
    check('A2 unarmed (255) round-trips', o2.bomb!.carrierNetId === 255 && o2.bomb!.fuseRemainingMs === 0);
    check('A3 mode id registered', isGameModeId('bomb') && MODE_CONFIG.bomb.respawns && !MODE_CONFIG.bomb.teams);
  }

  // ---------- B. Arming ----------
  {
    const { room } = newRoom(2);
    check('B1 no arm before PLAYING', carrierOf(room) === null);
    reachPlaying(room);
    scatter(room, [0, 1]);
    tick(room);
    const c = carrierOf(room);
    check('B2 arms on a live player once PLAYING', c === 0 || c === 1, `carrier=${c}`);
    const f0 = fuseOf(room);
    check('B3 fuse starts near full', Math.abs(f0 - BOMB.fuseMs) < 300, `fuse=${f0}`);
    advance(room, 1000);
    const f1 = fuseOf(room);
    check('B4 fuse counts down', f0 - f1 > 800 && f0 - f1 < 1300, `dropped ${f0 - f1}ms`);
    check('B5 carrier stable while nobody is near', carrierOf(room) === c);
  }

  // ---------- C. Passing ----------
  {
    const { room } = newRoom(2);
    reachPlaying(room);
    scatter(room, [0, 1]);
    tick(room);
    const a = carrierOf(room)!;
    const b = a === 0 ? 1 : 0;
    const fuseBefore = fuseOf(room);
    // Ram: bring b within passRadius of a.
    const ap = playerOf(room, a).body.translation();
    place(playerOf(room, b), ap.x + 1.0, ap.z);
    tick(room);
    check('C1 ram passes the bomb', carrierOf(room) === b, `carrier=${carrierOf(room)} want=${b}`);
    const fuseAfter = fuseOf(room);
    check('C2 fuse does NOT reset on a pass', fuseBefore - fuseAfter < 300 && fuseAfter < fuseBefore, `before=${fuseBefore} after=${fuseAfter}`);
    // Still adjacent: a is immune, so the bomb must stay with b...
    advance(room, BOMB.immunityMs - 300);
    check('C3 tag-back immunity holds', carrierOf(room) === b);
    // ...until the immunity lapses, then a can be tagged again.
    advance(room, 600);
    check('C4 immunity expires -> passes back', carrierOf(room) === a, `carrier=${carrierOf(room)}`);
  }

  // ---------- D. Detonation ----------
  {
    const { room, socks } = newRoom(3);
    reachPlaying(room);
    scatter(room, [0, 1, 2]);
    tick(room);
    const x = carrierOf(room)!; // the doomed carrier
    const others = [0, 1, 2].filter((id) => id !== x);
    const [y, z] = others;
    // X at origin; Y inside the blast at half radius; Z far outside.
    place(playerOf(room, x), 0, 0);
    place(playerOf(room, y), BOMB.blastRadius / 2, 0);
    place(playerOf(room, z), 30, 0);
    const fuse = fuseOf(room);
    advance(room, fuse + 200);
    check('D1 fuse expiry kills the carrier', playerOf(room, x).dead);
    const yHp = playerOf(room, y).health;
    const expected = 100 - BOMB.blastDamage * 0.5;
    check('D2 blast splash with falloff', Math.abs(yHp - expected) < 8, `hp=${yHp.toFixed(1)} want≈${expected}`);
    check('D3 far player untouched', playerOf(room, z).health === 100);
    check('D4 survivors score, carrier does not',
      playerOf(room, y).score === BOMB.survivorPoints &&
      playerOf(room, z).score === BOMB.survivorPoints &&
      playerOf(room, x).score === 0);
    // Kill feed: the Death frame must be attributed to the BOMB weapon.
    const deaths = socks[0].frames.filter((f) => f.tag === MsgTag.Death).map((f) => decodeDeath(f.buf));
    const boom = deaths.find((d) => d.victimNetId === x);
    check('D5 death frame carries the BOMB chip', !!boom && boom.weapon === WeaponType.BOMB, `weapon=${boom?.weapon}`);
    check('D6 disarmed right after detonation', carrierOf(room) === null);
    // Re-arm on a survivor after the breather (carrier may have respawned by then).
    advance(room, Math.max(BOMB.rearmDelayMs, RESPAWN_MS) + 200);
    const again = carrierOf(room);
    check('D7 re-arms on a live player', again !== null, `carrier=${again}`);
    check('D8 dead carrier respawned (mode respawns)', !playerOf(room, x).dead);
  }

  // ---------- E. Carrier lost to combat ----------
  {
    const { room } = newRoom(2);
    reachPlaying(room);
    scatter(room, [0, 1]);
    tick(room);
    const a = carrierOf(room)!;
    const b = a === 0 ? 1 : 0;
    room.applyDamage(playerOf(room, b), playerOf(room, a), 500, { x: 1, y: 0, z: 0 }, V, WeaponType.MACHINE_GUN);
    tick(room);
    check('E1 combat death fizzles the bomb', carrierOf(room) === null);
    check('E2 no survival points for a fizzle', playerOf(room, b).score === 0);
    advance(room, Math.max(BOMB.rearmDelayMs, RESPAWN_MS) + 200);
    check('E3 re-arms after the breather', carrierOf(room) !== null);
  }

  // ---------- F. Reset ----------
  {
    const { room } = newRoom(2);
    reachPlaying(room);
    scatter(room, [0, 1]);
    tick(room);
    check('F1 armed pre-reset', carrierOf(room) !== null);
    room.mode.reset(room.ctx);
    check('F2 reset disarms', carrierOf(room) === null && fuseOf(room) === 0);
    scatter(room, [0, 1]);
    tick(room);
    check('F3 arms again after reset', carrierOf(room) !== null);
  }

  Date.now = realNow;
  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (failed) {
    for (const f of fails) console.log('  ✗ ' + f);
    process.exit(1);
  }
}

main().catch((e) => {
  Date.now = realNow;
  console.error(e);
  process.exit(1);
});
