/**
 * Real 2-client interactive test. Boots server + vite, opens two Chromium
 * clients, verifies they see each other, drives each to collect a weapon,
 * fires, and reports the full state timeline + any console/page errors.
 * This exercises the actual browser interaction path the in-process
 * harnesses skip.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium, type Page, type Browser } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const GAME_PORT = 3033;
const WEB_PORT = 5188;

interface Dbg {
  kart: { x: number; y: number; z: number };
  speed: number;
  heading: number;
  net: { connected: boolean; localNetId: number | null; remoteCount: number; reconcileError: number };
  combat: { phase: number; health: number; weapon: string | null; ammo: number; score: number; dead: boolean; status: number };
}

const getState = (p: Page) =>
  p.evaluate(() => (window as unknown as { __NITRO__: { getState: () => Dbg } }).__NITRO__.getState()) as Promise<Dbg>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function hold(page: Page, keys: string[], ms: number): Promise<void> {
  for (const k of keys) await page.keyboard.down(k);
  await sleep(ms);
  for (const k of keys) await page.keyboard.up(k);
}

// Drive toward a target (x,z) using bang-bang steering for up to `budgetMs`.
async function driveTo(page: Page, tx: number, tz: number, budgetMs: number): Promise<number> {
  const start = Date.now();
  let best = Infinity;
  while (Date.now() - start < budgetMs) {
    const s = await getState(page);
    const dx = tx - s.kart.x;
    const dz = tz - s.kart.z;
    const dist = Math.hypot(dx, dz);
    best = Math.min(best, dist);
    if (dist < 1.2) break;
    // desired heading: atan2(dx, -dz) matches engine heading convention
    const desired = Math.atan2(dx, -dz);
    let err = desired - s.heading;
    while (err > Math.PI) err -= 2 * Math.PI;
    while (err < -Math.PI) err += 2 * Math.PI;
    const steer = err > 0.15 ? ['KeyD'] : err < -0.15 ? ['KeyA'] : [];
    await hold(page, ['KeyW', ...steer], 120);
  }
  return best;
}

async function main(): Promise<void> {
  const procs: ChildProcess[] = [];
  const spawnP = (cmd: string, args: string[], env: Record<string, string>) => {
    const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore', detached: true });
    procs.push(p);
    return p;
  };

  spawnP('npx', ['tsx', 'apps/game-server/src/server.ts'], {
    PORT: String(GAME_PORT),
    NITRO_MIN_PLAYERS: '2',
    NITRO_COUNTDOWN_S: '1',
  });
  spawnP('npx', ['vite', 'apps/client', '--port', String(WEB_PORT), '--strictPort'], {
    VITE_WS_URL: `ws://localhost:${GAME_PORT}`,
  });

  const errors: string[] = [];
  const findings: string[] = [];
  let browser: Browser | undefined;
  try {
    await sleep(5000);
    browser = await chromium.launch();
    const mkPage = async (label: string): Promise<Page> => {
      const page = await browser!.newPage({ viewport: { width: 900, height: 650 } });
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(`[${label}] ${m.text()}`);
      });
      page.on('pageerror', (e) => errors.push(`[${label}] ${String(e)}`));
      await page.goto(`http://localhost:${WEB_PORT}/`, { waitUntil: 'load' });
      await page.waitForFunction(
        () => (window as unknown as { __NITRO__?: { ready: boolean } }).__NITRO__?.ready,
        { timeout: 15000 },
      );
      return page;
    };

    const A = await mkPage('A');
    const B = await mkPage('B');
    await sleep(4000); // connect + countdown + PLAYING

    const a0 = await getState(A);
    const b0 = await getState(B);
    console.log('A init:', JSON.stringify(a0.net), 'phase', a0.combat.phase);
    console.log('B init:', JSON.stringify(b0.net), 'phase', b0.combat.phase);

    // 1) Mutual visibility
    if (a0.net.remoteCount === 1 && b0.net.remoteCount === 1) findings.push('PASS  mutual visibility (each sees 1 remote)');
    else findings.push(`FAIL  mutual visibility A.remote=${a0.net.remoteCount} B.remote=${b0.net.remoteCount}`);

    // 2) Both in PLAYING after countdown
    if (a0.combat.phase === 2 && b0.combat.phase === 2) findings.push('PASS  both reached PLAYING');
    else findings.push(`FAIL  phase A=${a0.combat.phase} B=${b0.combat.phase} (2=PLAYING)`);

    // 3) A drives — B should observe A's position change (remote motion)
    const aPosBefore = { ...a0.kart };
    await hold(A, ['KeyW'], 1500);
    const a1 = await getState(A);
    const movedA = Math.hypot(a1.kart.x - aPosBefore.x, a1.kart.z - aPosBefore.z);
    findings.push(movedA > 2 ? `PASS  A drivable (moved ${movedA.toFixed(1)}m)` : `FAIL  A barely moved (${movedA.toFixed(1)}m)`);

    // 4) A collects a weapon by driving onto nearest pickup
    const pickups = [
      { x: -8, z: -8 }, { x: 8, z: 8 }, { x: 0, z: 12 },
      { x: -12, z: 0 }, { x: 12, z: 0 }, { x: 0, z: -12 },
    ];
    const near = pickups.sort((p, q) => {
      const dp = Math.hypot(p.x - a1.kart.x, p.z - a1.kart.z);
      const dq = Math.hypot(q.x - a1.kart.x, q.z - a1.kart.z);
      return dp - dq;
    })[0];
    const best = await driveTo(A, near.x, near.z, 12000);
    await sleep(500);
    const a2 = await getState(A);
    findings.push(
      a2.combat.weapon
        ? `PASS  A collected weapon "${a2.combat.weapon}" ammo=${a2.combat.ammo} (approached ${best.toFixed(1)}m)`
        : `FAIL  A collected no weapon after driving to pickup (best ${best.toFixed(1)}m, weapon=${a2.combat.weapon})`,
    );

    // 5) A fires; look for any combat effect (ammo decrement is server-confirmed)
    if (a2.combat.weapon) {
      const ammoBefore = a2.combat.ammo;
      await hold(A, ['KeyF'], 400);
      await sleep(600);
      const a3 = await getState(A);
      const fired = a3.combat.ammo < ammoBefore || a3.combat.weapon === null;
      findings.push(
        fired
          ? `PASS  A fired (ammo ${ammoBefore} → ${a3.combat.ammo}, weapon ${a3.combat.weapon})`
          : `FAIL  A fire had no effect (ammo stayed ${a3.combat.ammo}, weapon ${a3.combat.weapon})`,
      );
    }

    // 6) reconcile error sane
    const aF = await getState(A);
    findings.push(
      Math.abs(aF.net.reconcileError) < 1
        ? `PASS  reconcile error small (${aF.net.reconcileError.toFixed(3)})`
        : `FAIL  reconcile error large (${aF.net.reconcileError.toFixed(3)})`,
    );

    // 7) B still healthy & connected
    const bF = await getState(B);
    findings.push(
      bF.net.connected && bF.net.remoteCount === 1
        ? `PASS  B stable (connected, sees A)`
        : `FAIL  B unstable connected=${bF.net.connected} remote=${bF.net.remoteCount}`,
    );
  } catch (e) {
    findings.push(`FATAL ${String(e)}`);
  } finally {
    console.log('\n=== FINDINGS ===');
    for (const f of findings) console.log(f);
    console.log(`\nconsole/page errors: ${errors.length}`);
    for (const e of errors.slice(0, 15)) console.log('  ' + e);
    if (browser) await browser.close();
    for (const p of procs) {
      try {
        if (p.pid) process.kill(-p.pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
    }
  }
  const failed = findings.filter((f) => f.startsWith('FAIL') || f.startsWith('FATAL'));
  process.exit(failed.length === 0 && errors.length === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('interactive test fatal:', e);
  process.exit(1);
});
