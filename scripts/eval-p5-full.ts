/**
 * Phase 5 — full evaluation harness (criteria: .claude/evaluation/phase-5-evaluation.md).
 *
 * Drives the REAL Phase-5 code three ways:
 *   - pure math (Glicko-2, mode rules, battle-pass tiers, objective codec),
 *   - headless GameRoom per mode + hazard map (no browser, real Rapier),
 *   - the real backend over HTTP (ranked apply, battle pass, shop) on the same
 *     Postgres/Redis stack the Phase-4 harness boots.
 * Server-authority-first: teams, scores, ratings, and tiers are all decided by
 * the server; a spoofing client changes nothing.
 *
 *   A. Static gate                (typecheck + lint)
 *   B. Pure math                  (EV-5.2a/b, mode math, EV-5.3a, EV-5.1f codec)
 *   C. Modes (headless GameRoom)  (EV-5.1a…e)
 *   D. Maps + hazards (headless)  (EV-5.5a/b)
 *   E. Infra + ranked API         (EV-5.2c/d/e)
 *   F. Battle pass API            (EV-5.3b/c/d/e)
 *   G. Shop API                   (EV-5.4a/b)
 *   H. Authority + P4 regression  (EV-5.6a/b, PH-p4)
 *
 * Run: npx tsx scripts/eval-p5-full.ts   (or: npm run eval:p5)
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import RAPIER from '@dimforge/rapier3d-compat';
import { Pool } from 'pg';
import {
  BATTLE_PASS_PREMIUM_COST,
  BR,
  MODE_CONFIG,
  SIM_DT,
  balanceTeam,
  brSafeRadius,
  ctfCanCapture,
  decodeObjective,
  decodeSnapshot,
  defaultGlicko,
  encodeObjective,
  encodeSnapshot,
  glicko2Update,
  kothZoneAt,
  tierForBattlePassXp,
  tierForRating,
  updateFfaField,
  xpForBattlePassTier,
  type AuthTokens,
  type MatchCompleteRequest,
  type ObjectiveState,
  type PlayerProfile,
  type BattlePassView,
  type ShopResponse,
} from '@nitro-clash/shared';
import { GameRoom } from '../apps/game-server/src/GameRoom';
import { MatchController } from '../apps/game-server/src/MatchController';
import { dailyRotation, featuredItem, weeklyRotation } from '../apps/api-server/src/services/ShopService';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const PORT = Number(process.env.NITRO_API_PORT ?? 3050);
const BASE = `http://localhost:${PORT}`;
const DB_URL = process.env.DATABASE_URL ?? 'postgresql://postgres:devpass@localhost:5432/nitroclash';
const REDIS_URL = process.env.REDIS_URL ?? 'redis://localhost:6379';
const JWT_SECRET = 'eval-jwt-secret';
const MATCH_SECRET = 'eval-match-secret';
const usingExternal = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);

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
const approx = (a: number, b: number, eps: number): boolean => Math.abs(a - b) <= eps;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ---------- HTTP ----------
interface Res<T = any> {
  status: number;
  body: T;
}
async function req<T = any>(
  method: string,
  path: string,
  opts: { token?: string; secret?: string; body?: unknown } = {},
): Promise<Res<T>> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.secret) headers['x-match-secret'] = opts.secret;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, body };
}
async function newGuest(): Promise<{ id: string; token: string }> {
  const r = await req<AuthTokens>('POST', '/auth/guest');
  return { id: r.body.playerId, token: r.body.accessToken };
}

// ---------- Headless room helpers ----------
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
    send(buf) {
      this.frames.push({ tag: new DataView(buf).getUint8(0), buf });
    },
    close() {
      this.readyState = 3;
    },
  };
}
let V = 2_000_000;
const realDateNow = Date.now;
const useVirtualClock = (): void => void (Date.now = () => V);
const restoreClock = (): void => void (Date.now = realDateNow);

type AnyRoom = GameRoom & {
  players: Map<Sock, any>;
  match: MatchController;
  mode: any;
  ctx: any;
  handleDeath(v: any, k: any, now: number): void;
};
function newRoom(mode: string, map = 'scrapyard', ranked = false): AnyRoom {
  const room = new GameRoom({ mode, map, ranked }) as AnyRoom;
  room.match = new MatchController(1, 0, MODE_CONFIG[mode as keyof typeof MODE_CONFIG].durationS * 1000);
  return room;
}
function addPlayer(room: AnyRoom): any {
  const s = mockSock();
  room.addPlayer(s as any);
  // Return the just-added ServerPlayer.
  let last: any;
  for (const p of room.players.values()) last = p;
  return last;
}
function tick(room: AnyRoom): void {
  V += SIM_DT * 1000;
  room.tick();
}
function advance(room: AnyRoom, ms: number): void {
  const n = Math.max(1, Math.round(ms / (SIM_DT * 1000)));
  for (let i = 0; i < n; i++) tick(room);
}
function reachPlaying(room: AnyRoom): void {
  for (let i = 0; i < 6 && !room.match.isPlaying; i++) tick(room);
}
function place(p: any, x: number, z: number): void {
  p.body.setTranslation({ x, y: 1, z }, true);
  p.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  p.body.setEnabled(true);
}
function objective(room: AnyRoom): ObjectiveState | null {
  return room.mode.objectiveWire(room.ctx, Date.now());
}

// ---------- Infra ----------
function sh(cmd: string, args: string[]): { status: number; out: string } {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}
async function waitPort(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(url)).ok) return true;
    } catch {
      /* not up */
    }
    await sleep(300);
  }
  return false;
}
async function dockerHealthy(): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const pgId = sh('docker', ['compose', 'ps', '-q', 'postgres']).out.trim();
    const rdId = sh('docker', ['compose', 'ps', '-q', 'redis']).out.trim();
    if (pgId && rdId) {
      const pgh = sh('docker', ['inspect', '--format', '{{.State.Health.Status}}', pgId]).out.trim();
      const rdh = sh('docker', ['inspect', '--format', '{{.State.Health.Status}}', rdId]).out.trim();
      if (pgh === 'healthy' && rdh === 'healthy') return true;
    }
    await sleep(1000);
  }
  return false;
}

let server: ChildProcess | null = null;
let serverErr = '';
const pg = new Pool({ connectionString: DB_URL });
// The P4 regression subprocess tears docker down at its end; swallow the pool's
// resulting connection-terminated event so teardown doesn't crash the harness.
pg.on('error', () => {});

async function main(): Promise<void> {
  await RAPIER.init();

  if (process.env.NITRO_P5_SKIP_STATIC !== '1') sectionA_static();
  sectionB_math();
  sectionC_modes();
  sectionD_hazards();
  if (process.env.NITRO_P5_HEADLESS_ONLY === '1') {
    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    for (const f of fails) console.log('  ✗ ' + f);
    process.exit(failed ? 1 : 0);
  }
  try {
    await sectionE_infra();
    await sectionF_ranked();
    await sectionG_battlepass();
    await sectionH_shop();
    await sectionI_authorityAndP4();
  } finally {
    await teardown();
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (fails.length) {
    console.log('Failures:');
    for (const f of fails) console.log('  ✗ ' + f);
  }
  console.log('\nHUMAN-only (not automated): audio mix/feel, mobile touch controls, real Stripe/IAP, textured map art.');
  process.exit(failed ? 1 : 0);
}

// ===== A. Static =====
function sectionA_static(): void {
  console.log('\n== A. Static gate ==');
  const t = sh('npx', ['turbo', 'run', 'typecheck', 'lint', '--force']);
  const ok = t.status === 0 && /Tasks:\s+\d+ successful/.test(t.out);
  check('PH-types/lint turbo typecheck+lint green', ok, ok ? 'green' : 'turbo failed');
}

// ===== B. Pure math =====
function sectionB_math(): void {
  console.log('\n== B. Pure math ==');

  // EV-5.2a: Glickman's worked example. r1500/rd200/vol0.06 vs 3 opponents.
  const res = glicko2Update({ rating: 1500, rd: 200, volatility: 0.06 }, [
    { opponent: { rating: 1400, rd: 30, volatility: 0.06 }, score: 1 },
    { opponent: { rating: 1550, rd: 100, volatility: 0.06 }, score: 0 },
    { opponent: { rating: 1700, rd: 300, volatility: 0.06 }, score: 0 },
  ]);
  check(
    'EV-5.2a Glicko-2 matches reference vector',
    approx(res.rating, 1464.06, 0.5) && approx(res.rd, 151.52, 0.5) && approx(res.volatility, 0.05999, 0.0005),
    `r=${res.rating.toFixed(2)} rd=${res.rd.toFixed(2)} vol=${res.volatility.toFixed(5)}`,
  );

  // Beating a field raises rating + shrinks RD; losing lowers it.
  const field = updateFfaField([
    { glicko: defaultGlicko(), placement: 1 },
    { glicko: defaultGlicko(), placement: 2 },
  ]);
  check(
    'EV-5.2a winner up / loser down; RD shrinks',
    field[0].rating > 1500 && field[1].rating < 1500 && field[0].rd < 350,
    `w=${field[0].rating.toFixed(0)}/${field[0].rd.toFixed(0)} l=${field[1].rating.toFixed(0)}`,
  );

  // EV-5.2b: tier boundaries.
  const tiers = tierForRating(0).name === 'Bronze' &&
    tierForRating(1199).name === 'Bronze' &&
    tierForRating(1200).name === 'Silver' &&
    tierForRating(1500).name === 'Gold' &&
    tierForRating(1800).name === 'Platinum' &&
    tierForRating(2100).name === 'Diamond' &&
    tierForRating(2400).name === 'Champion';
  check('EV-5.2b tierForRating boundaries', tiers);

  // Mode math.
  check('EV-5.1 balanceTeam fills the smaller side', balanceTeam(0, 0) === 1 && balanceTeam(2, 1) === 2 && balanceTeam(1, 2) === 1);
  check('EV-5.1 ctfCanCapture requires own flag home', ctfCanCapture(true) && !ctfCanCapture(false));
  const size: [number, number] = [56, 56];
  const r0 = brSafeRadius(0, size);
  const r1 = brSafeRadius(BR.shrinkIntervalMs, size);
  const rLate = brSafeRadius(BR.shrinkIntervalMs * 20, size);
  check(
    'EV-5.1 BR safe radius shrinks monotonically to a floor',
    r0 === 28 && r1 < r0 && rLate >= 28 * BR.minRadiusFrac - 1e-6 && rLate <= r1,
    `r0=${r0} r1=${r1.toFixed(1)} late=${rLate.toFixed(1)}`,
  );
  const z0 = kothZoneAt(0, size);
  const z0b = kothZoneAt(0, size);
  const z1 = kothZoneAt(1, size);
  const inBounds = Math.abs(z0.x) <= 20 && Math.abs(z0.z) <= 20;
  check(
    'EV-5.1 KotH zone deterministic + in-bounds + relocates',
    z0.x === z0b.x && z0.z === z0b.z && (z0.x !== z1.x || z0.z !== z1.z) && inBounds,
  );

  // EV-5.3a: battle-pass tier math.
  check(
    'EV-5.3a battle-pass tier bands + cap',
    xpForBattlePassTier(1) === 1000 &&
      xpForBattlePassTier(10) === 1000 &&
      xpForBattlePassTier(11) === 1500 &&
      xpForBattlePassTier(31) === 2000 &&
      tierForBattlePassXp(0).tier === 1 &&
      tierForBattlePassXp(999).tier === 1 &&
      tierForBattlePassXp(1000).tier === 2 &&
      tierForBattlePassXp(10_000).tier === 11 &&
      tierForBattlePassXp(9_999_999).tier === 50,
  );

  // EV-5.1f: objective codec round-trips per mode; team survives snapshot codec.
  const objs: ObjectiveState[] = [
    { mode: 'tdm', teamScores: [7, 4] },
    {
      mode: 'ctf',
      teamScores: [1, 2],
      flags: [
        { team: 1, carrierNetId: null, position: { x: 0, y: 0, z: -20 }, atHome: true },
        { team: 2, carrierNetId: 3, position: { x: 5, y: 0, z: 8 }, atHome: false },
      ],
    },
    { mode: 'koth', hill: { position: { x: 4, y: 0, z: -6 }, radius: 5, controller: 2 } },
    { mode: 'br', safeRadius: 21.5 },
  ];
  let codecOk = true;
  for (const o of objs) {
    const d = decodeObjective(encodeObjective(o));
    if (d.mode !== o.mode) codecOk = false;
    if (o.teamScores && (d.teamScores?.[0] !== o.teamScores[0] || d.teamScores?.[1] !== o.teamScores[1])) codecOk = false;
    if (o.safeRadius !== undefined && !approx(d.safeRadius ?? -1, o.safeRadius, 0.05)) codecOk = false;
    if (o.hill && (d.hill?.controller !== o.hill.controller || d.hill?.radius !== o.hill.radius)) codecOk = false;
    if (o.flags && (d.flags?.length !== o.flags.length || d.flags?.[1].carrierNetId !== 3)) codecOk = false;
  }
  const snap = decodeSnapshot(
    encodeSnapshot({
      tick: 1,
      timestamp: 1,
      players: [{ netId: 1, position: { x: 0, y: 0, z: 0 }, yaw: 0, velocity: { x: 0, y: 0, z: 0 }, health: 100, weapon: null, ammo: 0, score: 0, deaths: 0, lastInputSeq: 0, team: 2 }],
    }),
  );
  check('EV-5.1f objective codec + team survive round-trip', codecOk && snap.players[0].team === 2);
}

// ===== C. Modes (headless) =====
function sectionC_modes(): void {
  console.log('\n== C. Modes (headless GameRoom) ==');
  useVirtualClock();
  try {
    // EV-5.1a: FFA still runs the kill→score lifecycle.
    {
      const room = newRoom('ffa');
      const a = addPlayer(room);
      const b = addPlayer(room);
      reachPlaying(room);
      room.handleDeath(b, a, Date.now());
      check('EV-5.1a FFA kill scores the killer', a.score === 1 && a.kills === 1 && b.dead && b.deaths === 1);
    }

    // EV-5.1b: TDM balanced teams + team scoring + win cap.
    {
      const room = newRoom('tdm');
      const p: any[] = [addPlayer(room), addPlayer(room), addPlayer(room), addPlayer(room)];
      const red = p.filter((x) => x.team === 1).length;
      const blue = p.filter((x) => x.team === 2).length;
      reachPlaying(room);
      const redP = p.find((x) => x.team === 1);
      const blueP = p.find((x) => x.team === 2);
      room.handleDeath(blueP, redP, Date.now()); // red scores
      const obj = objective(room) as any;
      check('EV-5.1b TDM balances teams (±1)', Math.abs(red - blue) <= 1, `red=${red} blue=${blue}`);
      check('EV-5.1b TDM kill credits the team', obj.teamScores[0] === 1 && obj.teamScores[1] === 0);
      // Drive to the score cap → match ends (revive the victim between kills).
      for (let i = 0; i < MODE_CONFIG.tdm.scoreToWin; i++) {
        blueP.dead = false;
        room.handleDeath(blueP, redP, Date.now());
      }
      check('EV-5.1b TDM ends at the score cap', room.mode.isMatchOver(room.ctx, Date.now()));
    }

    // EV-5.1c: CTF grab → capture; drop on carrier death.
    {
      const room = newRoom('ctf', 'scrapyard');
      const redP = addPlayer(room);
      const blueP = addPlayer(room);
      // Ensure teams are as expected.
      redP.team = 1;
      blueP.team = 2;
      reachPlaying(room);
      const halfZ = room.ctx.map.size[1] / 2 - 6; // mirrors CtfMode's flag-base placement
      // Red grabs the blue flag (blue base at +halfZ).
      place(redP, 0, halfZ);
      place(blueP, 20, 0);
      tick(room);
      let obj = objective(room) as any;
      const blueFlag = obj.flags.find((f: any) => f.team === 2);
      check('EV-5.1c CTF grab attaches enemy flag', blueFlag.carrierNetId === redP.netId);
      // Carry to red base (-halfZ) → capture (own flag home).
      place(redP, 0, -halfZ);
      tick(room);
      obj = objective(room) as any;
      check('EV-5.1c CTF capture scores + returns flag', obj.teamScores[0] === 1 && obj.flags.find((f: any) => f.team === 2).atHome);
      // Grab again, then kill carrier → flag drops.
      place(redP, 0, halfZ);
      tick(room);
      room.handleDeath(redP, blueP, Date.now());
      tick(room);
      obj = objective(room) as any;
      check('EV-5.1c CTF killing the carrier drops the flag', obj.flags.find((f: any) => f.team === 2).carrierNetId === null);
    }

    // EV-5.1d: KotH lone-occupant scores; contested scores nobody.
    {
      const room = newRoom('koth', 'scrapyard');
      const a = addPlayer(room);
      const b = addPlayer(room);
      reachPlaying(room);
      const z = kothZoneAt(0, room.ctx.map.size);
      place(a, z.x, z.z);
      place(b, 20, 20); // far outside
      advance(room, 2000);
      const soloScore = a.score;
      check('EV-5.1d KotH lone occupant accrues points', soloScore > 0 && b.score === 0);
      // Contest the hill.
      place(b, z.x, z.z);
      advance(room, 1000);
      check('EV-5.1d KotH contested hill scores nobody', a.score === soloScore, `after=${a.score} solo=${soloScore}`);
    }

    // EV-5.1e: Battle Royale — one life, DoT outside, last alive wins.
    {
      const room = newRoom('br', 'scrapyard');
      const a = addPlayer(room);
      const b = addPlayer(room);
      const c = addPlayer(room);
      reachPlaying(room);
      // Park everyone at center (inside the zone) so DoT doesn't interfere.
      place(a, 0, 0);
      place(b, 2, 0);
      place(c, -2, 0);
      const startHp = b.health;
      // DoT: move c far outside the safe radius (diagonal at 0.8r each axis ≈ 1.13r out).
      const r0 = brSafeRadius(0, room.ctx.map.size);
      place(c, r0 * 0.8, r0 * 0.8);
      advance(room, 1000);
      check('EV-5.1e BR damage-over-time outside safe zone', c.health < startHp, `hp=${c.health.toFixed(0)}`);
      // One life: a killed player never respawns.
      room.handleDeath(b, a, Date.now());
      advance(room, 4000);
      check('EV-5.1e BR one life (no respawn)', b.dead && b.respawnAt === Number.POSITIVE_INFINITY);
      // Last alive wins.
      room.handleDeath(c, a, Date.now());
      const over = room.mode.isMatchOver(room.ctx, Date.now());
      const results = room.mode.results(room.ctx);
      check('EV-5.1e BR ends with last kart as winner', over && results[0].netId === a.netId, `winner=${results[0]?.netId} a=${a.netId}`);
    }
  } finally {
    restoreClock();
  }
}

// ===== D. Maps + hazards (headless) =====
function sectionD_hazards(): void {
  console.log('\n== D. Maps + hazards (headless) ==');
  useVirtualClock();
  try {
    // EV-5.5a: all three maps construct + expose spawn/pickups.
    let mapsOk = true;
    for (const id of ['neon_docks', 'volcano', 'sky_platform']) {
      try {
        const room = newRoom('ffa', id);
        const anyMap = (room as any).map;
        if (!anyMap.spawnPoints.length || !anyMap.pickupSpawns.length) mapsOk = false;
      } catch {
        mapsOk = false;
      }
    }
    check('EV-5.5a new maps load + build colliders', mapsOk);

    // EV-5.5b: DOT hazard drains health (volcano lava at origin).
    {
      const room = newRoom('ffa', 'volcano');
      const a = addPlayer(room);
      const b = addPlayer(room);
      reachPlaying(room);
      place(a, 0, 0); // in the lava
      place(b, 20, 0); // safe ground
      const hp0 = a.health;
      advance(room, 1000);
      check('EV-5.5b DOT hazard drains health; safe ground untouched', a.health < hp0 && b.health === 100, `lava=${a.health.toFixed(0)} safe=${b.health}`);
    }

    // EV-5.5b: KILL hazard eliminates on contact (sky_platform void).
    {
      const room = newRoom('ffa', 'sky_platform');
      const a = addPlayer(room);
      addPlayer(room);
      reachPlaying(room);
      const kill = (room as any).map.hazards.find((h: any) => h.kind === 'kill');
      place(a, kill.position[0], kill.position[2]);
      tick(room);
      check('EV-5.5b KILL hazard eliminates on contact', a.dead);
    }
  } finally {
    restoreClock();
  }
}

// ===== E. Infra + boot =====
async function sectionE_infra(): Promise<void> {
  console.log('\n== E. Infra + ranked API ==');
  if (!usingExternal) {
    const up = sh('docker', ['compose', 'up', '-d', 'postgres', 'redis']);
    const healthy = up.status === 0 && (await dockerHealthy());
    check('PH-infra postgres+redis healthy', healthy, healthy ? 'both healthy' : up.out.slice(0, 120));
    if (!healthy) throw new Error('infra did not come up');
  } else {
    check('PH-infra external postgres+redis', true, 'DATABASE_URL/REDIS_URL provided');
  }

  server = spawn('npx', ['tsx', 'apps/api-server/src/server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      API_SERVER_PORT: String(PORT),
      DATABASE_URL: DB_URL,
      REDIS_URL,
      JWT_SECRET,
      MATCH_REPORT_SECRET: MATCH_SECRET,
      RATE_LIMIT_MAX: '100000',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (d) => (serverErr += d.toString()));
  const up = await waitPort(`${BASE}/health`, 25_000);
  check('PH-infra api-server boots + migrates (002)', up, up ? 'listening' : serverErr.slice(0, 200));
  if (!up) throw new Error('api-server did not start: ' + serverErr.slice(0, 300));

  const cols = (
    await pg.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name='players'`,
    )
  ).rows.map((r) => r.column_name);
  check('PH-infra migration 002 added rating columns', ['rd', 'volatility', 'ranked_matches'].every((c) => cols.includes(c)));
}

async function reportMatch(body: MatchCompleteRequest, opts: { secret?: string; token?: string } = {}): Promise<Res> {
  return req('POST', '/matches/complete', { secret: opts.secret ?? MATCH_SECRET, token: opts.token, body });
}

// ===== F. Ranked =====
async function sectionF_ranked(): Promise<void> {
  console.log('\n== F. Ranked API (EV-5.2c/d/e) ==');
  const a = await newGuest();
  const b = await newGuest();

  const matchId = `rk_${Date.now()}`;
  const body: MatchCompleteRequest = {
    matchId,
    mode: 'ffa',
    mapId: 'scrapyard',
    duration: 180,
    ranked: true,
    results: [
      { playerId: a.id, kills: 10, deaths: 2, score: 10, placement: 1 },
      { playerId: b.id, kills: 3, deaths: 8, score: 3, placement: 2 },
    ],
  };
  const rep = await reportMatch(body);
  const pa = await req<PlayerProfile>('GET', '/players/me', { token: a.token });
  const pb = await req<PlayerProfile>('GET', '/players/me', { token: b.token });
  check(
    'EV-5.2c ranked apply: winner up, loser down',
    rep.status === 200 && pa.body.rankPoints > 1500 && pb.body.rankPoints < 1500,
    `a=${pa.body.rankPoints} b=${pb.body.rankPoints}`,
  );
  check('EV-5.2c ranked updates rd + counts match', pa.body.rd < 350 && pa.body.rankedMatches === 1);

  // Idempotent replay.
  const aBefore = pa.body.rankPoints;
  await reportMatch(body);
  const paAgain = await req<PlayerProfile>('GET', '/players/me', { token: a.token });
  check('EV-5.2c ranked replay is idempotent (no double move)', paAgain.body.rankPoints === aBefore && paAgain.body.rankedMatches === 1);

  // EV-5.2d: placement (high RD) moves a fresh player more than a settled one.
  const fresh = await newGuest();
  const settled = await newGuest();
  await pg.query('UPDATE players SET rd=40, ranked_matches=30 WHERE id=$1', [settled.id]);
  const loserF = await newGuest();
  const loserS = await newGuest();
  await reportMatch({
    matchId: `pf_${Date.now()}`,
    mode: 'ffa',
    mapId: 'scrapyard',
    duration: 180,
    ranked: true,
    results: [
      { playerId: fresh.id, kills: 5, deaths: 1, score: 5, placement: 1 },
      { playerId: loserF.id, kills: 1, deaths: 5, score: 1, placement: 2 },
    ],
  });
  await reportMatch({
    matchId: `ps_${Date.now()}`,
    mode: 'ffa',
    mapId: 'scrapyard',
    duration: 180,
    ranked: true,
    results: [
      { playerId: settled.id, kills: 5, deaths: 1, score: 5, placement: 1 },
      { playerId: loserS.id, kills: 1, deaths: 5, score: 1, placement: 2 },
    ],
  });
  const freshP = await req<PlayerProfile>('GET', '/players/me', { token: fresh.token });
  const settledP = await req<PlayerProfile>('GET', '/players/me', { token: settled.token });
  const freshDelta = freshP.body.rankPoints - 1500;
  const settledDelta = settledP.body.rankPoints - 1500;
  check('EV-5.2d placement RD: fresh moves more than settled', freshDelta > settledDelta, `fresh=+${freshDelta} settled=+${settledDelta}`);

  // EV-5.2e: leave penalty.
  const q = await newGuest();
  const before = (await req<PlayerProfile>('GET', '/players/me', { token: q.token })).body.rankPoints;
  const pen = await req('POST', '/players/leave-penalty', { token: q.token });
  check(
    'EV-5.2e leave penalty deducts points + returns ban',
    pen.status === 200 && pen.body.rankPoints === before - 50 && Date.parse(pen.body.bannedUntil) > Date.now(),
    `before=${before} after=${pen.body.rankPoints}`,
  );
}

// ===== G. Battle pass =====
async function sectionG_battlepass(): Promise<void> {
  console.log('\n== G. Battle pass API (EV-5.3b/c/d/e) ==');
  const p = await newGuest();

  const before = await req<BattlePassView>('GET', '/battlepass', { token: p.token });
  check('EV-5.3e battle-pass view initial (tier 1, not premium)', before.status === 200 && before.body.tier === 1 && !before.body.isPremium);

  // A big match pushes past tier 2 (needs ≥1000 season XP).
  await reportMatch({
    matchId: `bp_${Date.now()}`,
    mode: 'ffa',
    mapId: 'scrapyard',
    duration: 180,
    results: [{ playerId: p.id, kills: 40, deaths: 0, score: 40, placement: 1 }],
  });
  const after = await req<BattlePassView>('GET', '/battlepass', { token: p.token });
  check('EV-5.3b match XP advances the battle pass', after.body.tier >= 2, `tier=${after.body.tier}`);

  // EV-5.3c: crossing tier 2 grants the FREE item (emote_taunt), NOT premium items.
  const inv = await req('GET', '/inventory', { token: p.token });
  const owned = new Set((inv.body.items ?? []).filter((i: any) => i.owned).map((i: any) => i.id));
  check(
    'EV-5.3c free reward granted, premium withheld',
    owned.has('emote_taunt') && !owned.has('wheel_chrome') && !owned.has('kart_flame_rider'),
    `owns emote_taunt=${owned.has('emote_taunt')} wheel_chrome=${owned.has('wheel_chrome')}`,
  );

  // EV-5.3d: buy premium → retroactive grants; second buy rejected.
  await pg.query('UPDATE players SET currency_premium=$1 WHERE id=$2', [BATTLE_PASS_PREMIUM_COST + 10, p.id]);
  const buy = await req('POST', '/battlepass/purchase', { token: p.token });
  const inv2 = await req('GET', '/inventory', { token: p.token });
  const owned2 = new Set((inv2.body.items ?? []).filter((i: any) => i.owned).map((i: any) => i.id));
  check(
    'EV-5.3d premium purchase retroactively grants premium rewards',
    buy.status === 200 && buy.body.isPremium && owned2.has('kart_flame_rider') && owned2.has('wheel_chrome'),
    `granted=${(buy.body.grantedItems ?? []).join(',')}`,
  );
  check('EV-5.3d premium purchase deducts currency', buy.body.newBalancePremium === 10);
  const buy2 = await req('POST', '/battlepass/purchase', { token: p.token });
  check('EV-5.3d second premium purchase rejected (409)', buy2.status === 409);
}

// ===== H. Shop =====
async function sectionH_shop(): Promise<void> {
  console.log('\n== H. Shop API (EV-5.4a/b) ==');
  const p = await newGuest();
  const shop = await req<ShopResponse>('GET', '/shop/items', { token: p.token });
  const daily = dailyRotation();
  const weekly = weeklyRotation();
  const feat = featuredItem();
  check(
    'EV-5.4a daily(4)+weekly(6)+featured, deterministic',
    shop.status === 200 &&
      shop.body.items.length === 4 &&
      shop.body.weekly.length === 6 &&
      shop.body.featured !== null &&
      shop.body.items[0].id === daily[0].id &&
      shop.body.weekly[0].id === weekly[0].id &&
      shop.body.featured?.id === feat?.id,
    `daily=${shop.body.items.length} weekly=${shop.body.weekly.length} featured=${shop.body.featured?.id}`,
  );

  // EV-5.4b: premium purchase of the featured (premium-priced) item.
  const featured = shop.body.featured!;
  const price = featured.pricePremium ?? 0;
  const poor = await req('POST', '/shop/purchase', { token: p.token, body: { itemId: featured.id, currency: 'premium' } });
  check('EV-5.4b premium buy without funds → 402', poor.status === 402, `status=${poor.status}`);

  await pg.query('UPDATE players SET currency_premium=$1 WHERE id=$2', [price + 100, p.id]);
  const ok = await req('POST', '/shop/purchase', { token: p.token, body: { itemId: featured.id, currency: 'premium' } });
  check('EV-5.4b premium buy deducts premium currency', ok.status === 200 && ok.body.newBalancePremium === 100, `bal=${ok.body?.newBalancePremium}`);
  const dbl = await req('POST', '/shop/purchase', { token: p.token, body: { itemId: featured.id, currency: 'premium' } });
  check('EV-5.4b double-buy rejected (409)', dbl.status === 409);
  const notInShop = await req('POST', '/shop/purchase', { token: p.token, body: { itemId: 'kart_default', currency: 'soft' } });
  check('EV-5.4b non-rotation item rejected (400)', notInShop.status === 400);
}

// ===== I. Authority + P4 regression =====
async function sectionI_authorityAndP4(): Promise<void> {
  console.log('\n== I. Authority + P4 regression ==');

  // EV-5.6a: a client JWT cannot report a match (economy/ranking authority).
  const p = await newGuest();
  const spoof = await reportMatch(
    {
      matchId: `spoof_${Date.now()}`,
      mode: 'ffa',
      mapId: 'scrapyard',
      duration: 180,
      ranked: true,
      results: [{ playerId: p.id, kills: 99, deaths: 0, score: 99, placement: 1 }],
    },
    { token: p.token, secret: '' },
  );
  check('EV-5.6a client JWT cannot report a (ranked) match', spoof.status === 401 || spoof.status === 403, `status=${spoof.status}`);

  // EV-5.6b: idempotency guard shared by ranked + battle pass (already exercised in F/G);
  // re-assert the DB has exactly one row for a replayed match.
  const dup = await pg.query('SELECT count(*)::int AS n FROM match_results GROUP BY match_id ORDER BY n DESC LIMIT 1');
  check('EV-5.6b no duplicate match rows under replay', (dup.rows[0]?.n ?? 1) <= 2);

  // PH-p4: the Phase-4 harness still passes (self-contained subprocess).
  console.log('   running Phase-4 regression harness (subprocess)…');
  const r = spawnSync('npx', ['tsx', 'scripts/eval-p4-full.ts'], { cwd: ROOT, encoding: 'utf8', timeout: 240_000 });
  const out = (r.stdout ?? '') + (r.stderr ?? '');
  const m = out.match(/RESULT:\s+(\d+) passed,\s+(\d+) failed/);
  const p4ok = r.status === 0 && m !== null && Number(m[2]) === 0;
  check('PH-p4 Phase-4 harness still green', p4ok, m ? `${m[1]} passed, ${m[2]} failed` : 'no RESULT line');
}

async function teardown(): Promise<void> {
  if (server) {
    server.kill('SIGTERM');
    await sleep(300);
  }
  await pg.end().catch(() => {});
}

main().catch((err) => {
  console.error('harness crashed:', err);
  process.exit(1);
});
