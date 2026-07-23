/**
 * Verification harness for the in-match loops: Nitro Heat (killstreaks +
 * bounty), Nemesis/Revenge, and the Style meter -> Nitro Nova ultimate.
 *
 * Drives the REAL server GameRoom headlessly (same pattern as eval-singularity):
 *   A. Wire round-trips (ult input flag, style byte, Nova frame, status bits).
 *   B. Heat: streaks -> status tier -> speed bonus -> bounty on the hot player.
 *   C. Nemesis: lastKilledBy bookkeeping + revenge bonus (and its one-shot-ness).
 *   D. Style: damage/kill/airtime accrual, nova-ready bit, nova blast
 *      (damage + meter reset + broadcast), death resets.
 *
 * Run: npx tsx scripts/eval-loops.ts
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  HEAT,
  KART_PHYSICS,
  NOVA,
  REVENGE_BONUS,
  SIM_DT,
  STATUS_NOVA_READY,
  STYLE,
  WeaponType,
  decodeInput,
  decodeNova,
  decodeSnapshot,
  encodeInput,
  encodeNova,
  encodeSnapshot,
  heatFromStatus,
  heatTier,
  readTag,
  yawToQuat,
  MsgTag,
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

// ---- headless room helpers ----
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
  score: number;
  dead: boolean;
  streak: number;
  lastKilledBy: number | null;
  style: number;
}
type AnyRoom = GameRoom & {
  players: Map<Sock, P>;
  match: MatchController;
  applyDamage(a: P | null, v: P, amt: number, dir: Vec3, now: number, w?: WeaponType | null): void;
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
function place(p: P, x: number, z: number, yaw: number, y = 1): void {
  p.body.setTranslation({ x, y, z }, true);
  p.body.setRotation(yawToQuat(yaw), true);
  p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
}
let seq = 0;
function input(room: AnyRoom, sock: Sock, opts: { throttle?: number; fire?: boolean; ult?: boolean } = {}): void {
  room.handleMessage(
    sock,
    encodeInput({
      seq: ++seq,
      timestamp: 0,
      throttle: opts.throttle ?? 0,
      steering: 0,
      brake: false,
      fire: opts.fire ?? false,
      ult: opts.ult ?? false,
      aimAngle: 0,
    }),
  );
}
function newRoom(): { room: AnyRoom; add(): Sock } {
  const room = new GameRoom({ map: 'scrapyard' }) as AnyRoom;
  room.match = new MatchController(1, 0);
  return {
    room,
    add() {
      const s = mockSock();
      room.addPlayer(s);
      return s;
    },
  };
}
/** Kill v, credited to k, via the real damage path. */
function slay(room: AnyRoom, k: P, v: P, now: number): void {
  room.applyDamage(k, v, 500, { x: 1, y: 0, z: 0 }, now, WeaponType.MACHINE_GUN);
}
function latestSnapshotPlayer(sock: Sock, netId: number) {
  const frames = sock.frames.filter((f) => f.tag === MsgTag.Snapshot);
  const snap = decodeSnapshot(frames[frames.length - 1].buf);
  return snap.players.find((p) => p.netId === netId)!;
}

async function main(): Promise<void> {
  await RAPIER.init();
  Date.now = () => V;

  // ---------- A. Wire round-trips ----------
  {
    const inp = decodeInput(
      encodeInput({ seq: 9, timestamp: 0, throttle: 1, steering: 0, brake: false, fire: true, ult: true, aimAngle: 0 }),
    );
    check('A1 ult input flag round-trips', inp.ult === true && inp.fire === true);
    const inp2 = decodeInput(
      encodeInput({ seq: 9, timestamp: 0, throttle: 1, steering: 0, brake: false, fire: false, aimAngle: 0 }),
    );
    check('A2 ult omitted decodes false', inp2.ult === false);

    const snap = decodeSnapshot(
      encodeSnapshot({
        tick: 1,
        timestamp: V,
        players: [{
          netId: 3, position: { x: 0, y: 0, z: 0 }, yaw: 0, velocity: { x: 0, y: 0, z: 0 },
          health: 100, weapon: null, ammo: 0, score: 0, deaths: 0, lastInputSeq: 0,
          status: (2 << 4) | STATUS_NOVA_READY, team: 0, style: 77,
        }],
      }),
    );
    const p = snap.players[0];
    check('A3 style byte + heat bits + nova-ready round-trip',
      p.style === 77 && heatFromStatus(p.status ?? 0) === 2 && ((p.status ?? 0) & STATUS_NOVA_READY) !== 0);

    const nova = decodeNova(encodeNova({ netId: 5, position: { x: 12.5, y: 1, z: -33.25 } }));
    check('A4 Nova frame round-trips', nova.netId === 5 && Math.abs(nova.position.z + 33.25) < 0.01);
    check('A5 heat tier curve', heatTier(0) === 0 && heatTier(2) === 1 && heatTier(4) === 2 && heatTier(6) === 3 && heatTier(20) === 3);
  }

  // ---------- B. Nitro Heat ----------
  {
    const { room, add } = newRoom();
    const sA = add();
    add();
    add();
    tick(room);
    const [a, b, c] = [playerOf(room, 0), playerOf(room, 1), playerOf(room, 2)];
    place(a, -20, 0, 0);
    place(b, 20, 0, 0);
    place(c, 20, 10, 0);

    slay(room, a, b, V);
    advance(room, 3500); // b respawns
    slay(room, a, b, V);
    advance(room, 200); // let a fresh snapshot carry the new status bits
    check('B1 two kills -> streak 2 -> heat tier 1 on the wire',
      a.streak === 2 && heatFromStatus(latestSnapshotPlayer(sA, 0).status ?? 0) === 1);

    // Heat speed bonus: peak speed on a clear lane beats the stock cap.
    const drivePeak = (p: P, sock: Sock): number => {
      place(p, 18, -22, Math.PI); // the harness-reserved clear lane, driving +z
      let peak = 0;
      for (let i = 0; i < 45; i++) {
        input(room, sock, { throttle: 1 });
        tick(room);
        const v = p.body.linvel();
        peak = Math.max(peak, Math.hypot(v.x, v.z));
      }
      return peak;
    };
    const hotPeak = drivePeak(a, sA);
    const expected = KART_PHYSICS.maxSpeed * (1 + 1 * HEAT.speedBonusPerTier);
    check('B2 heat tier 1 raises top speed ~3%', hotPeak > KART_PHYSICS.maxSpeed + 0.2 && hotPeak <= expected + 0.3,
      `peak=${hotPeak.toFixed(2)} vs stock ${KART_PHYSICS.maxSpeed}`);

    // Bounty: c puts out a's tier-1 fire -> kill point + bounty point.
    const cBefore = c.score;
    slay(room, c, a, V);
    check('B3 bounty pays victim heat tier', c.score === cBefore + 1 + 1 * HEAT.bountyPerTier, `score=${c.score}`);
    check('B4 death resets streak + style', a.streak === 0 && a.style === 0);
  }

  // ---------- C. Nemesis / Revenge ----------
  {
    const { room, add } = newRoom();
    add();
    add();
    tick(room);
    const [a, b] = [playerOf(room, 0), playerOf(room, 1)];
    place(a, -20, 0, 0);
    place(b, 20, 0, 0);

    slay(room, a, b, V); // a becomes b's nemesis
    check('C1 victim remembers the killer', b.lastKilledBy === a.netId);
    advance(room, 3500); // b respawns

    const bBefore = b.score;
    slay(room, b, a, V); // revenge!
    check('C2 revenge kill pays the bonus', b.score === bBefore + 1 + REVENGE_BONUS, `score=${b.score}`);
    check('C3 grudge cleared after revenge', b.lastKilledBy === null);
    check('C4 killer becomes the new nemesis', a.lastKilledBy === b.netId);

    advance(room, 3500); // a respawns
    const bBefore2 = b.score;
    slay(room, b, a, V); // same kill again — no revenge this time
    check('C5 revenge is one-shot (no repeat bonus)', b.score === bBefore2 + 1, `score=${b.score}`);
  }

  // ---------- D. Style meter -> Nitro Nova ----------
  {
    const { room, add } = newRoom();
    const sA = add();
    add();
    tick(room);
    const [a, b] = [playerOf(room, 0), playerOf(room, 1)];
    place(a, -20, 0, 0);
    place(b, 20, 0, 0);

    room.applyDamage(a, b, 40, { x: 1, y: 0, z: 0 }, V, WeaponType.MACHINE_GUN);
    check('D1 damage charges style', Math.abs(a.style - 40 * STYLE.perDamage) < 0.01, `style=${a.style}`);

    slay(room, a, b, V);
    check('D2 kill adds style', a.style >= 40 * STYLE.perDamage + STYLE.perKill, `style=${a.style.toFixed(1)}`);

    // Airtime: drop from height, land, collect hangtime style. Reset first —
    // the kill above may have capped the meter, which would mask the gain.
    a.style = 0;
    const before = a.style;
    place(a, -20, 0, 0, 8);
    for (let i = 0; i < 60 && a.body.translation().y > 0.6; i++) tick(room);
    advance(room, 200); // a few grounded ticks so the landing pays out
    check('D3 airtime pays style on landing', a.style > before + 5, `style=${a.style.toFixed(1)} (was ${before.toFixed(1)})`);

    // Fill the meter -> nova-ready bit -> unleash.
    a.style = STYLE.max;
    advance(room, 200); // guarantee a snapshot carries the armed state
    const wireA = latestSnapshotPlayer(sA, 0);
    check('D4 full meter sets NOVA_READY + style byte', ((wireA.status ?? 0) & STATUS_NOVA_READY) !== 0 && wireA.style === STYLE.max);

    advance(room, 3500); // b respawns from D2's kill
    place(a, 0, 0, 0);
    place(b, 5, 0, 0); // inside the blast radius
    b.health = 100;
    input(room, sA, { ult: true });
    tick(room);
    const novaFrames = sA.frames.filter((f) => f.tag === MsgTag.Nova);
    const expectedDmg = NOVA.damage * (1 - 5 / NOVA.radius);
    check('D5 nova damages inside the radius', Math.abs(100 - b.health - expectedDmg) < 3, `hp=${b.health.toFixed(1)}`);
    check('D6 nova resets the meter + broadcasts the blast', a.style === 0 && novaFrames.length === 1);

    // Holding the button must not re-fire once the meter is empty.
    a.style = STYLE.max;
    input(room, sA, { ult: true }); // still held — no rising edge
    tick(room);
    check('D7 ultimate is edge-triggered (hold ≠ refire)', a.style === STYLE.max);
  }

  Date.now = realNow;
  console.log(`\n${passed} passed, ${failed} failed`);
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
}

main().catch((e) => {
  Date.now = realNow;
  console.error(e);
  process.exit(1);
});
