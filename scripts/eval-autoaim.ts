/**
 * Focused eval for the auto-aim / homing weapon mechanics (drives the real
 * GameRoom on a virtual clock, same pattern as eval-p3-full):
 *
 *   AA-1  missile auto-aims at an off-axis enemy (not on the barrel line)
 *   AA-2  270° cone: an enemy directly BEHIND is never auto-targeted
 *   AA-3  homing: missile still hits a target that dodged sideways after launch
 *   AA-4  team modes: teammates are never auto-targeted, enemies still are
 *   AA-5  hitscan assist: MG hits an enemy ~30° off the barrel line
 *   AA-6  LOS: a wall-occluded pick is skipped for the next visible enemy
 */
import RAPIER from '@dimforge/rapier3d-compat';
import { SIM_DT, WEAPON_STATS, WeaponType, encodeInput, readTag, yawToQuat } from '@nitro-clash/shared';
import { GameRoom } from '../apps/game-server/src/GameRoom';
import { MatchController } from '../apps/game-server/src/MatchController';

let passed = 0;
let failed = 0;
const fails: string[] = [];
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { passed++; console.log(`PASS  ${name}${detail ? '   ' + detail : ''}`); }
  else { failed++; fails.push(name); console.log(`FAIL  ${name}${detail ? '   ' + detail : ''}`); }
}

interface Sock { readyState: number; frames: { tag: number; buf: ArrayBuffer }[]; send(b: ArrayBuffer): void; close(): void }
function mockSock(): Sock {
  return { readyState: 1, frames: [], send(b) { this.frames.push({ tag: readTag(b), buf: b }); }, close() { this.readyState = 3; } };
}

let V = 1_000_000;
Date.now = () => V;
type AnyRoom = GameRoom & Record<string, any>;
function tick(room: AnyRoom): void { V += SIM_DT * 1000; room.tick(); }
function advance(room: AnyRoom, ms: number): void { for (let i = 0, n = Math.max(1, Math.round(ms / (SIM_DT * 1000))); i < n; i++) tick(room); }

function newRoom(): { room: AnyRoom; add(): Sock } {
  const room = new GameRoom() as AnyRoom;
  room.match = new MatchController(1, 0);
  return { room, add() { const s = mockSock(); room.addPlayer(s); return s; } };
}
function playerOf(room: AnyRoom, netId: number): any {
  for (const p of room.players.values()) if (p.netId === netId) return p;
  throw new Error(`no player ${netId}`);
}
function place(p: any, x: number, z: number, yaw: number): void {
  p.body.setTranslation({ x, y: 1, z }, true);
  p.body.setRotation(yawToQuat(yaw), true);
  p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
}
/** Step once so the physics QUERY pipeline (castRay) sees teleported bodies —
 *  it only refreshes on world.step(), and fire logic raycasts pre-step. */
function settle(room: AnyRoom): void {
  tick(room);
}
function give(p: any, w: WeaponType): void { p.weapon = w; p.ammo = WEAPON_STATS[w].ammo; }
let seq = 0;
function fire(room: AnyRoom, sock: Sock): void {
  room.handleMessage(sock, encodeInput({ seq: ++seq, timestamp: 0, throttle: 0, steering: 0, brake: false, fire: true, aimAngle: 0 }));
  tick(room);
  room.handleMessage(sock, encodeInput({ seq: ++seq, timestamp: 0, throttle: 0, steering: 0, brake: false, fire: false, aimAngle: 0 }));
  tick(room);
}
function reachPlaying(room: AnyRoom): void { for (let i = 0; i < 4 && !room.match.isPlaying; i++) tick(room); }

async function main(): Promise<void> {
  await RAPIER.init();

  // ---- AA-1: off-axis auto-aim ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1);
    // A faces -z; B is ahead-left at ~27° off the barrel — a straight missile misses.
    place(A, -20, -10, 0);
    place(B, -15, -20, 0);
    give(A, WeaponType.MISSILE);
    settle(room);
    fire(room, sa);
    advance(room, 1500);
    check('AA-1 missile auto-aims off-axis enemy', B.health < 100, `B.health=${B.health}`);
  }

  // ---- AA-2: 270° cone excludes directly-behind ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1);
    place(A, -20, -10, 0); // faces -z
    place(B, -20, 0, 0);   // directly BEHIND A (+z)
    give(A, WeaponType.MISSILE);
    settle(room);
    fire(room, sa);
    advance(room, WEAPON_STATS[WeaponType.MISSILE].lifetime + 200);
    check('AA-2 enemy directly behind is not targeted', B.health === 100, `B.health=${B.health}`);
  }

  // ---- AA-3: homing chases a dodge ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1);
    place(A, 18, -8, 0);
    place(B, 18, -22, 0); // 14u dead ahead, in scrapyard's guaranteed-clear x=18 lane
    give(A, WeaponType.MISSILE);
    settle(room);
    fire(room, sa);
    place(B, 13, -20, 0); // B dodges 5u sideways right after launch —
    // a straight missile sails past (kart is ~1.2u wide); homing must convert
    // its remaining ~0.5s of flight into lateral pursuit to connect.
    advance(room, 2000);
    check('AA-3 homing missile still hits after dodge', B.health < 100, `B.health=${B.health}`);
  }

  // ---- AA-4: teammates never auto-targeted ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1), C = playerOf(room, 2);
    A.team = 1; B.team = 1; C.team = 2;
    place(A, -20, -10, 0);      // faces -z
    place(B, -20, -16, 0);      // teammate DEAD AHEAD (perfect score)
    place(C, -14, -18, 0);      // enemy further off-axis
    give(A, WeaponType.MISSILE);
    settle(room);
    fire(room, sa);
    advance(room, 1500);
    check('AA-4 teammate skipped, enemy hit', B.health === 100 && C.health < 100, `B=${B.health} C=${C.health}`);
  }

  // ---- AA-5: hitscan assist ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1);
    place(A, -20, -10, 0);  // faces -z
    place(B, -16, -17, 0);  // ~30° off the barrel, inside the ±45° assist cone
    give(A, WeaponType.MACHINE_GUN);
    settle(room);
    fire(room, sa);
    check('AA-5 MG assist hits ~30° off-axis enemy', B.health < 100, `B.health=${B.health}`);
  }

  // ---- AA-6: LOS occlusion skips to visible enemy ----
  {
    const { room, add } = newRoom();
    const [sa] = [add(), add(), add()];
    reachPlaying(room);
    const A = playerOf(room, 0), B = playerOf(room, 1), C = playerOf(room, 2);
    // Central box spans ±2 at (0,0). A south-west of it, facing it (yaw -3π/4).
    place(A, -6, -6, -3 * Math.PI / 4); // forward = (+.707,+.707), toward the box
    place(B, 6, 6, 0);   // dead-centred pick, but OCCLUDED by the box
    place(C, -6, 3, 0);  // ~45° off-axis, clear LOS (x=-6 lane misses the box)
    give(A, WeaponType.MISSILE);
    settle(room);
    fire(room, sa);
    advance(room, 2500);
    check('AA-6 occluded pick skipped for visible enemy', C.health < 100 && B.health === 100, `B=${B.health} C=${C.health}`);
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (fails.length) for (const f of fails) console.log('  ✗ ' + f);
  process.exit(failed ? 1 : 0);
}

void main();
