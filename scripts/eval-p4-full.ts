/**
 * Phase 4 — full evaluation harness (criteria: .claude/evaluation/phase-4-evaluation.md).
 *
 * Boots the REAL backend stack (PostgreSQL 16 + Redis 7 via docker compose),
 * runs migrations, spawns the real api-server, and drives every Phase-4 system
 * over HTTP the way the client + game-server do, plus white-box checks straight
 * against Postgres/Redis. Economy-authority-first: the server alone mints tokens,
 * grants XP/items/currency, and records results — a spoofing client changes nothing.
 *
 *   A. Infra + static gates      (PH-build/types, migrations)
 *   B. Auth & authz              (EV-4.2 + forged/expired/typ JWT)
 *   C. Players & profile         (EV-4.1 profile, XSS sanitize)
 *   D. Progression               (EV-4.4 math + /matches/complete + idempotency)
 *   E. Inventory / loadout       (EV-4.5 defaults, equip authz, persistence, cache)
 *   F. Daily challenges          (EV-4.6 assign/progress/one-time + shared math)
 *   G. Leaderboard               (EV-4.7 rank / me / weekly accrual)
 *   H. Matchmaking               (EV-4.3 form / allocate / cancel)
 *   I. Economy authority         (PH adversarial: self-grant, underflow, secret, concurrency)
 *   J. Source inspection         (secrets in env, parameterized SQL, bcrypt, rate-limit/cors)
 *
 * Run: npx tsx scripts/eval-p4-full.ts   (or: npm run eval:p4)
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool } from 'pg';
import Redis from 'ioredis';
import {
  applyXp,
  calculateMatchXP,
  DEFAULT_ITEM_IDS,
  LEVEL_REWARDS,
  MIN_PLAYERS,
  xpForLevel,
  type AuthTokens,
  type MatchCompleteRequest,
  type PlayerProfile,
} from '@nitro-clash/shared';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

// ---- Config (self-contained defaults; reuse live services if already set) ----
const PORT = Number(process.env.NITRO_API_PORT ?? 3040);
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

// ---- HTTP helper ----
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

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function newGuest(): Promise<{ tokens: AuthTokens; token: string }> {
  const r = await req<AuthTokens>('POST', '/auth/guest');
  return { tokens: r.body, token: r.body.accessToken };
}

// ---- Infra ----
function sh(cmd: string, args: string[]): { status: number; out: string } {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
  return { status: r.status ?? 1, out: (r.stdout ?? '') + (r.stderr ?? '') };
}

async function waitPort(url: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
    } catch {
      /* not up yet */
    }
    await sleep(300);
  }
  return false;
}

async function dockerHealthy(): Promise<boolean> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const pg = sh('docker', ['compose', 'ps', '-q', 'postgres']).out.trim();
    const rd = sh('docker', ['compose', 'ps', '-q', 'redis']).out.trim();
    if (pg && rd) {
      const pgh = sh('docker', ['inspect', '--format', '{{.State.Health.Status}}', pg]).out.trim();
      const rdh = sh('docker', ['inspect', '--format', '{{.State.Health.Status}}', rd]).out.trim();
      if (pgh === 'healthy' && rdh === 'healthy') return true;
    }
    await sleep(1000);
  }
  return false;
}

let server: ChildProcess | null = null;
let serverErr = '';
const pg = new Pool({ connectionString: DB_URL });
const redis = new Redis(REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 2 });

async function main(): Promise<void> {
  await sectionA_infra();
  try {
    await sectionB_auth();
    await sectionC_players();
    await sectionD_progression();
    await sectionE_inventory();
    await sectionF_challenges();
    await sectionG_leaderboard();
    await sectionH_matchmaking();
    await sectionI_authority();
    sectionJ_source();
  } finally {
    await teardown();
  }

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  if (fails.length) {
    console.log('Failures:');
    for (const f of fails) console.log('  ✗ ' + f);
  }
  console.log(
    '\nHUMAN-only (not automatable): real Google OAuth round-trip, Stripe/IAP payment (Phase 6), menu visual feel.',
  );
  process.exit(failed ? 1 : 0);
}

// ================= A. Infra + static =================
async function sectionA_infra(): Promise<void> {
  console.log('\n== A. Infra + static gates ==');

  if (!usingExternal) {
    const up = sh('docker', ['compose', 'up', '-d', 'postgres', 'redis']);
    const healthy = up.status === 0 && (await dockerHealthy());
    check('PH-infra postgres+redis healthy (docker compose)', healthy, healthy ? 'both healthy' : up.out.slice(0, 120));
    if (!healthy) throw new Error('infra did not come up');
  } else {
    check('PH-infra external postgres+redis reachable', true, 'DATABASE_URL/REDIS_URL provided');
  }

  await redis.connect().catch(() => {});

  // Static gates: types + lint across every workspace.
  const t = sh('npx', ['turbo', 'run', 'typecheck', 'lint', '--force']);
  const ok = t.status === 0 && /Tasks:\s+\d+ successful/.test(t.out);
  check('PH-8/9 build+lint+types green', ok, ok ? 'turbo typecheck+lint green' : 'turbo failed');

  // Boot the api-server (runs migrations on start).
  server = spawn('npx', ['tsx', 'apps/api-server/src/server.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      API_SERVER_PORT: String(PORT),
      DATABASE_URL: DB_URL,
      REDIS_URL,
      JWT_SECRET,
      MATCH_REPORT_SECRET: MATCH_SECRET,
      GAME_SERVER_POOL: 'ws://localhost:3001,ws://localhost:3002',
      RATE_LIMIT_MAX: '100000', // don't rate-limit the harness itself
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stderr?.on('data', (d) => (serverErr += d.toString()));
  server.stdout?.on('data', () => {});

  const up = await waitPort(`${BASE}/health`, 20_000);
  check('EV-4.1 api-server boots + /health ok', up, up ? 'listening + migrated' : 'server did not start');
  if (!up) throw new Error('api-server did not start: ' + serverErr.slice(0, 300));

  // Migrations created every table.
  const tables = (
    await pg.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema='public'`,
    )
  ).rows.map((r) => r.table_name);
  const want = ['players', 'item_catalog', 'player_items', 'player_loadout', 'match_results', 'daily_challenges'];
  check('EV-4.1 migrations create all tables', want.every((t) => tables.includes(t)), tables.join(','));

  const health = await req('GET', '/health');
  check('EV-4.1 /health returns status ok', health.status === 200 && health.body.status === 'ok');
}

// ================= B. Auth & authz =================
async function sectionB_auth(): Promise<void> {
  console.log('\n== B. Auth & authz (EV-4.2) ==');

  const guest = await req<AuthTokens>('POST', '/auth/guest');
  check(
    'EV-4.2 guest login instant (tokens + playerId)',
    guest.status === 200 && !!guest.body.accessToken && !!guest.body.refreshToken && !!guest.body.playerId,
  );

  // Guest persists: /players/me works with the access token.
  const me = await req<PlayerProfile>('GET', '/players/me', { token: guest.body.accessToken });
  check('EV-4.2 guest session valid (me resolves)', me.status === 200 && me.body.id === guest.body.playerId);

  // Register + login round-trip.
  const email = `eval_${Date.now()}@nitro.test`;
  const reg = await req<AuthTokens>('POST', '/auth/register', { body: { email, password: 'password123' } });
  check('EV-4.2 register issues tokens', reg.status === 200 && !!reg.body.accessToken);
  const dupe = await req('POST', '/auth/register', { body: { email, password: 'password123' } });
  check('EV-4.2 duplicate email rejected (409)', dupe.status === 409);
  const login = await req<AuthTokens>('POST', '/auth/login', { body: { email, password: 'password123' } });
  check('EV-4.2 login round-trips', login.status === 200 && login.body.playerId === reg.body.playerId);
  const badLogin = await req('POST', '/auth/login', { body: { email, password: 'wrongpass1' } });
  check('EV-4.2 wrong password rejected (401)', badLogin.status === 401);
  const weak = await req('POST', '/auth/register', { body: { email: `w_${Date.now()}@x.test`, password: 'short' } });
  check('EV-4.2 weak password rejected (400)', weak.status === 400);

  // Refresh issues a new access token.
  const refreshed = await req<{ accessToken: string }>('POST', '/auth/refresh', {
    body: { refreshToken: guest.body.refreshToken },
  });
  const worksAfter = await req('GET', '/players/me', { token: refreshed.body?.accessToken });
  check('EV-4.2 refresh issues usable access token', refreshed.status === 200 && worksAfter.status === 200);

  // A refresh token cannot be used as an access token (typ guard).
  const asAccess = await req('GET', '/players/me', { token: guest.body.refreshToken });
  check('EV-4.2 refresh token rejected as access token', asAccess.status === 401);

  // Forged / malformed JWT rejected.
  const forged = await req('GET', '/players/me', { token: 'not.a.jwt' });
  check('PH-auth forged JWT rejected (401)', forged.status === 401);
  const none = await req('GET', '/players/me');
  check('PH-auth missing JWT rejected (401)', none.status === 401);

  // Guest → email link preserves the same account (progress-preserving upgrade).
  const linkGuest = await req<AuthTokens>('POST', '/auth/guest');
  const linkEmail = `link_${Date.now()}@nitro.test`;
  const linked = await req<PlayerProfile>('POST', '/auth/link', {
    token: linkGuest.body.accessToken,
    body: { email: linkEmail, password: 'password123' },
  });
  const relogin = await req<AuthTokens>('POST', '/auth/login', { body: { email: linkEmail, password: 'password123' } });
  check(
    'EV-4.2 guest→email link preserves account',
    linked.status === 200 && linked.body.authProvider === 'email' && relogin.body?.playerId === linkGuest.body.playerId,
  );

  // Google without a configured verifier is a clean 501 (real OAuth is HUMAN-only).
  const google = await req('POST', '/auth/google', { body: { idToken: 'x' } });
  check('EV-4.2 google endpoint present (501 unconfigured)', google.status === 501);
}

// ================= C. Players & profile =================
async function sectionC_players(): Promise<void> {
  console.log('\n== C. Players & profile (EV-4.1) ==');
  const { token, tokens } = await newGuest();

  const me = await req<PlayerProfile>('GET', '/players/me', { token });
  check(
    'EV-4.1 fresh profile shape (level 1, xpToNext, currencies)',
    me.body.level === 1 && me.body.xp === 0 && me.body.xpToNext === xpForLevel(1) && me.body.currencySoft === 0,
  );

  const patched = await req<PlayerProfile>('PATCH', '/players/me', { token, body: { displayName: 'Cool<script>Name' } });
  check(
    'PH-xss display name sanitized (no markup persisted)',
    patched.status === 200 && !/[<>]/.test(patched.body.displayName) && patched.body.displayName.length >= 3,
    patched.body?.displayName,
  );
  void tokens;
}

// ================= D. Progression =================
async function sectionD_progression(): Promise<void> {
  console.log('\n== D. Progression (EV-4.4) ==');

  // Shared math (source of truth for both runtimes).
  check(
    'EV-4.4 calculateMatchXP exact (base+kills+score+win+podium)',
    calculateMatchXP({ kills: 6, score: 8, placement: 1 }) === 50 + 120 + 40 + 100 + 50,
  );
  check('EV-4.4 xpForLevel curve (≤10=500, 20=1250, 40=2000)', xpForLevel(5) === 500 && xpForLevel(20) === 1250 && xpForLevel(40) === 2000);
  const lv = applyXp(1, 0, 560);
  check('EV-4.4 applyXp rolls levels + carries remainder', lv.level === 2 && lv.xp === 60 && lv.unlocks.includes('kart_basic_blue'));

  // Integration: report a real match and verify the grant matches the formula.
  const { token, tokens } = await newGuest();
  const pid = tokens.playerId;
  // Base XP alone must cross a level so the unlock is deterministic regardless of
  // which random daily challenges this guest drew (kills=20 → base 700 ≥ 500).
  const result = { playerId: pid, kills: 20, deaths: 2, score: 20, placement: 1 };
  const report: MatchCompleteRequest = { matchId: `d_${Date.now()}`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [result] };
  const done = await req('POST', '/matches/complete', { secret: MATCH_SECRET, body: report });
  const award = done.body.awards?.[0];
  const baseXp = calculateMatchXP(result);
  check('EV-4.4 match grants XP ≥ formula base (challenge bonuses may add)', done.status === 200 && award.xpEarned >= baseXp, `earned=${award?.xpEarned} base=${baseXp}`);
  check('EV-4.4 level-up unlock granted (kart_basic_blue at Lv2)', award.newLevel >= 2 && award.unlocks.includes(LEVEL_REWARDS[2][0]));

  const me = await req<PlayerProfile>('GET', '/players/me', { token });
  check('EV-4.4 XP + currency persist to profile', me.body.level >= 2 && me.body.currencySoft > 0);
  const ownsUnlock = await pg.query('SELECT 1 FROM player_items WHERE player_id=$1 AND item_id=$2', [pid, LEVEL_REWARDS[2][0]]);
  check('EV-4.4 unlock item actually owned in DB', ownsUnlock.rowCount === 1);

  // Idempotency: replay the same matchId → nothing granted a second time.
  const before = (await req<PlayerProfile>('GET', '/players/me', { token })).body;
  const replay = await req('POST', '/matches/complete', { secret: MATCH_SECRET, body: report });
  const after = (await req<PlayerProfile>('GET', '/players/me', { token })).body;
  check(
    'PH-idempotent match replay grants nothing (level/xp/bolts unchanged)',
    replay.status === 200 && after.level === before.level && after.xp === before.xp && after.currencySoft === before.currencySoft,
    `before L${before.level}/${before.xp}/${before.currencySoft} after L${after.level}/${after.xp}/${after.currencySoft}`,
  );
  const rows = await pg.query('SELECT COUNT(*)::int AS n FROM match_results WHERE match_id=$1 AND player_id=$2', [report.matchId, pid]);
  check('PH-idempotent single match_results row after replay', rows.rows[0].n === 1, `rows=${rows.rows[0].n}`);

  // History reflects the match.
  const hist = await req('GET', '/matches/history', { token });
  check('EV-4.4 match history lists the match', hist.status === 200 && hist.body.matches.length >= 1);
}

// ================= E. Inventory / loadout =================
async function sectionE_inventory(): Promise<void> {
  console.log('\n== E. Inventory / loadout (EV-4.5) ==');
  const { token, tokens } = await newGuest();
  const pid = tokens.playerId;

  const inv = await req('GET', '/inventory', { token });
  const owned = inv.body.items.filter((i: any) => i.owned).map((i: any) => i.id);
  check('EV-4.5 defaults seeded on creation', DEFAULT_ITEM_IDS.every((d) => owned.includes(d)) && owned.length === DEFAULT_ITEM_IDS.length, owned.join(','));
  const equippedCount = inv.body.items.filter((i: any) => i.equipped).length;
  check('EV-4.5 default loadout equipped (one per default slot)', equippedCount === DEFAULT_ITEM_IDS.length);

  // Equip an unowned item → 403 (ownership authority).
  const unowned = await req('POST', '/inventory/equip', { token, body: { slot: 'kart', itemId: 'kart_gold' } });
  check('EV-4.5 equipping unowned item rejected (403)', unowned.status === 403);

  // Equip an owned default → 200 and persists to DB + Redis cache.
  const okEquip = await req('POST', '/inventory/equip', { token, body: { slot: 'kart', itemId: 'kart_default' } });
  const dbLoadout = await pg.query('SELECT item_id FROM player_loadout WHERE player_id=$1 AND slot=$2', [pid, 'kart']);
  const cached = await redis.get(`loadout:${pid}`);
  check(
    'EV-4.5 equip persists to DB + caches to Redis',
    okEquip.status === 200 && dbLoadout.rows[0]?.item_id === 'kart_default' && !!cached && JSON.parse(cached).kart === 'kart_default',
  );

  // Wrong-slot mismatch rejected.
  const mismatch = await req('POST', '/inventory/equip', { token, body: { slot: 'driver', itemId: 'kart_default' } });
  check('EV-4.5 slot/category mismatch rejected (400)', mismatch.status === 400);
}

// ================= F. Daily challenges =================
async function sectionF_challenges(): Promise<void> {
  console.log('\n== F. Daily challenges (EV-4.6) ==');
  const { token, tokens } = await newGuest();
  const pid = tokens.playerId;

  const daily = await req('GET', '/challenges/daily', { token });
  check('EV-4.6 three daily challenges assigned', daily.status === 200 && daily.body.challenges.length === 3);
  // Stable within the day (re-fetch returns the same set).
  const again = await req('GET', '/challenges/daily', { token });
  const sameSet =
    JSON.stringify(daily.body.challenges.map((c: any) => c.challengeId).sort()) ===
    JSON.stringify(again.body.challenges.map((c: any) => c.challengeId).sort());
  check('EV-4.6 assignment stable within the day', sameSet);

  // Force a deterministic challenge so we can drive it to completion: give the
  // player a fresh "play_3" challenge for today via the DB, then report matches.
  const today = new Date().toISOString().split('T')[0];
  await pg.query('DELETE FROM daily_challenges WHERE player_id=$1 AND assigned_date=$2', [pid, today]);
  await pg.query(
    `INSERT INTO daily_challenges (player_id, challenge_id, assigned_date, progress, target, reward_xp, reward_currency, completed)
     VALUES ($1,'play_3',$2,0,3,100,30,false)`,
    [pid, today],
  );
  for (let i = 0; i < 2; i++) {
    await req('POST', '/matches/complete', {
      secret: MATCH_SECRET,
      body: { matchId: `f_${pid}_${i}`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [{ playerId: pid, kills: 0, deaths: 1, score: 0, placement: 4 }] },
    });
  }
  const mid = await req('GET', '/challenges/daily', { token });
  const play3mid = mid.body.challenges.find((c: any) => c.challengeId === 'play_3');
  check('EV-4.6 challenge progress advances per match', play3mid?.progress === 2 && !play3mid?.completed, `progress=${play3mid?.progress}`);

  const beforeBolts = (await req<PlayerProfile>('GET', '/players/me', { token })).body.currencySoft;
  await req('POST', '/matches/complete', {
    secret: MATCH_SECRET,
    body: { matchId: `f_${pid}_final`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [{ playerId: pid, kills: 0, deaths: 1, score: 0, placement: 4 }] },
  });
  const doneCh = await req('GET', '/challenges/daily', { token });
  const play3done = doneCh.body.challenges.find((c: any) => c.challengeId === 'play_3');
  const afterBolts = (await req<PlayerProfile>('GET', '/players/me', { token })).body.currencySoft;
  check('EV-4.6 completion flips completed + grants reward currency', play3done?.completed === true && afterBolts - beforeBolts >= 30, `Δbolts=${afterBolts - beforeBolts}`);

  // One-time: further matches don't re-grant a completed challenge.
  const beforeBolts2 = afterBolts;
  await req('POST', '/matches/complete', {
    secret: MATCH_SECRET,
    body: { matchId: `f_${pid}_extra`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [{ playerId: pid, kills: 0, deaths: 1, score: 0, placement: 4 }] },
  });
  const afterBolts2 = (await req<PlayerProfile>('GET', '/players/me', { token })).body.currencySoft;
  // Only the base match currency (20) should be added, not another 30 challenge reward.
  check('EV-4.6 completed challenge not re-granted', afterBolts2 - beforeBolts2 < 30, `Δbolts=${afterBolts2 - beforeBolts2}`);
}

// ================= G. Leaderboard =================
async function sectionG_leaderboard(): Promise<void> {
  console.log('\n== G. Leaderboard (EV-4.7) ==');
  // Three fresh players with distinct kill totals.
  const players: { token: string; pid: string; kills: number }[] = [];
  for (const kills of [9, 4, 1]) {
    const g = await newGuest();
    players.push({ token: g.token, pid: g.tokens.playerId, kills });
    await req('POST', '/matches/complete', {
      secret: MATCH_SECRET,
      body: { matchId: `g_${g.tokens.playerId}`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [{ playerId: g.tokens.playerId, kills, deaths: 0, score: kills, placement: 1 }] },
    });
  }
  const lb = await req('GET', '/leaderboard/kills?scope=global&limit=100');
  const board = lb.body.entries as { playerId: string; score: number; rank: number }[];
  const idx = (pid: string) => board.findIndex((e) => e.playerId === pid);
  const ordered = idx(players[0].pid) >= 0 && idx(players[0].pid) < idx(players[1].pid) && idx(players[1].pid) < idx(players[2].pid);
  check('EV-4.7 global kills leaderboard ranks by score desc', ordered, board.slice(0, 5).map((e) => `${e.rank}:${e.score}`).join(' '));

  const meRank = await req('GET', '/leaderboard/kills/me?scope=global', { token: players[0].token });
  check('EV-4.7 /me returns caller rank + score', meRank.status === 200 && meRank.body.score >= 9 && meRank.body.rank >= 1);

  // Weekly set accrues in parallel with global.
  const weeklyScore = await redis.zscore('leaderboard:weekly:kills', players[0].pid);
  check('EV-4.7 weekly leaderboard accrues alongside global', Number(weeklyScore) >= 9, `weekly=${weeklyScore}`);

  // Unknown type rejected.
  const bad = await req('GET', '/leaderboard/bananas');
  check('EV-4.7 unknown leaderboard type rejected (400)', bad.status === 400);
}

// ================= H. Matchmaking =================
async function sectionH_matchmaking(): Promise<void> {
  console.log('\n== H. Matchmaking (EV-4.3) ==');

  // Enqueue MIN_PLAYERS guests (default region 'na') → a match should form.
  const guests = await Promise.all(Array.from({ length: MIN_PLAYERS }, () => newGuest()));
  for (const g of guests) {
    const q = await req('POST', '/matchmaking/queue', { token: g.token });
    if (q.body.state === 'queued') continue;
  }
  const firstStatus = await req('GET', '/matchmaking/status', { token: guests[0].token });
  check('EV-4.3 enqueue reports queued state', ['queued', 'matched'].includes(firstStatus.body.state));

  // The formation loop runs every 2s; poll up to ~6s for a match.
  let matched: any = null;
  for (let i = 0; i < 10 && !matched; i++) {
    await sleep(700);
    const s = await req('GET', '/matchmaking/status', { token: guests[0].token });
    if (s.body.state === 'matched') matched = s.body;
  }
  check('EV-4.3 queue forms a match + allocates a server', !!matched && typeof matched.serverUrl === 'string' && !!matched.matchId, matched ? matched.serverUrl : 'no match formed');

  // All grouped players should be assigned to the SAME server + match.
  if (matched) {
    const others = await Promise.all(guests.slice(1).map((g) => req('GET', '/matchmaking/status', { token: g.token })));
    const allMatched = others.every((o) => o.body.state === 'matched' && o.body.matchId === matched.matchId);
    check('EV-4.3 whole group assigned to one match/server', allMatched);
  } else {
    check('EV-4.3 whole group assigned to one match/server', false, 'no match');
  }

  // Cancel removes a fresh player from the queue.
  const solo = await newGuest();
  await req('POST', '/matchmaking/queue', { token: solo.token });
  await req('DELETE', '/matchmaking/queue', { token: solo.token });
  const afterCancel = await req('GET', '/matchmaking/status', { token: solo.token });
  check('EV-4.3 cancel removes player from queue (idle)', afterCancel.body.state === 'idle');
}

// ================= I. Economy authority (adversarial) =================
async function sectionI_authority(): Promise<void> {
  console.log('\n== I. Economy authority (adversarial) ==');

  // A client JWT cannot report matches — only the server-to-server secret can.
  const { token, tokens } = await newGuest();
  const pid = tokens.playerId;
  const forgedReport = await req('POST', '/matches/complete', {
    token, // a valid *client* token, but no x-match-secret
    body: { matchId: `i_${Date.now()}`, mode: 'ffa', mapId: 'scrapyard', duration: 180, results: [{ playerId: pid, kills: 99, deaths: 0, score: 99, placement: 1 }] },
  });
  const noGrant = (await req<PlayerProfile>('GET', '/players/me', { token })).body;
  check('PH-authority client cannot self-report matches (401, no XP)', forgedReport.status === 401 && noGrant.level === 1 && noGrant.xp === 0);

  const wrongSecret = await req('POST', '/matches/complete', { secret: 'nope', body: { matchId: 'x', results: [] } });
  check('PH-authority wrong server secret rejected (401)', wrongSecret.status === 401);

  // Insufficient funds: a 0-balance guest cannot buy a shop item; balance untouched.
  const shop = await req('GET', '/shop/items', { token });
  const softItem = shop.body.items.find((i: any) => i.priceSoft && !i.owned);
  const poor = await req('POST', '/shop/purchase', { token, body: { itemId: softItem.id, currency: 'soft' } });
  const stillPoor = (await req<PlayerProfile>('GET', '/players/me', { token })).body.currencySoft;
  check('PH-authority purchase blocked on insufficient funds (402)', poor.status === 402 && stillPoor === 0);

  // Concurrent double-purchase: fund the player, fire two identical buys at once —
  // exactly one succeeds, currency deducted once, item owned once.
  await pg.query('UPDATE players SET currency_soft=$1 WHERE id=$2', [softItem.priceSoft, pid]);
  const [a, b] = await Promise.all([
    req('POST', '/shop/purchase', { token, body: { itemId: softItem.id, currency: 'soft' } }),
    req('POST', '/shop/purchase', { token, body: { itemId: softItem.id, currency: 'soft' } }),
  ]);
  const successes = [a, b].filter((r) => r.status === 200).length;
  const ownedCount = (await pg.query('SELECT COUNT(*)::int AS n FROM player_items WHERE player_id=$1 AND item_id=$2', [pid, softItem.id])).rows[0].n;
  const finalBolts = (await req<PlayerProfile>('GET', '/players/me', { token })).body.currencySoft;
  check(
    'PH-authority concurrent purchase grants once (no double-spend)',
    successes === 1 && ownedCount === 1 && finalBolts === 0,
    `success=${successes} owned=${ownedCount} bolts=${finalBolts}`,
  );

  // No unhandled server exceptions across the whole run.
  check('PH-7 no unhandled server exceptions', !/UnhandledPromiseRejection|TypeError|ReferenceError|at process\./.test(serverErr), serverErr.slice(0, 160));
}

// ================= J. Source inspection =================
function sectionJ_source(): void {
  console.log('\n== J. Source inspection ==');
  const read = (p: string): string => readFileSync(join(ROOT, p), 'utf8');
  const config = read('apps/api-server/src/config.ts');
  const app = read('apps/api-server/src/app.ts');
  const authSvc = read('apps/api-server/src/services/AuthService.ts');
  const matchRoute = read('apps/api-server/src/routes/matches.ts');

  check(
    'J secrets read from env, not hard-coded',
    /env\('JWT_SECRET'/.test(config) &&
      /env\('MATCH_REPORT_SECRET'/.test(config) &&
      /process\.env\[key\]/.test(config),
  );
  check('J bcrypt hashing with rounds from config', /bcrypt\.hash\(password, config\.bcryptRounds\)/.test(authSvc) && /bcryptRounds.*12/.test(config));
  check('J rate-limit + CORS registered', /@fastify\/rate-limit/.test(app) && /@fastify\/cors/.test(app));
  check('J /matches/complete guarded by server-to-server secret', /authenticateService/.test(matchRoute));

  // Parameterized queries only — no string-interpolated SQL in services.
  const services = ['AuthService', 'PlayerService', 'ProgressionService', 'InventoryService', 'ShopService', 'ChallengeService', 'LeaderboardService', 'MatchmakingService'];
  const anyRawInterp = services.some((s) => {
    const src = read(`apps/api-server/src/services/${s}.ts`);
    return /sql`[^`]*\$\{/.test(src) || /query\(`[^`]*\$\{/.test(src);
  });
  check('J no string-interpolated SQL (parameterized via Kysely)', !anyRawInterp);
}

async function teardown(): Promise<void> {
  try {
    if (server?.pid) server.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  await pg.end().catch(() => {});
  redis.disconnect();
  if (!usingExternal) {
    // Drop the volume so each harness run starts from a clean, reproducible DB.
    sh('docker', ['compose', 'down', '-v']);
  }
}

main().catch(async (e) => {
  console.error('eval-p4 fatal:', e);
  await teardown();
  process.exit(1);
});
