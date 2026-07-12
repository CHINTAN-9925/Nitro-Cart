/**
 * Reproduce the reported symptoms: movement lag, screen glare, weapons not
 * working. Boots the full dev stack (server + vite), loads one real client,
 * measures FPS + frame pacing while driving, screenshots the scene, and drives
 * onto a pickup to test firing. Then repeats CLIENT-ONLY (no server) to capture
 * the offline-fallback experience where weapons can't work.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium, type Page, type Browser } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Dbg {
  kart: { x: number; z: number };
  speed: number;
  heading: number;
  fps: number;
  net: { connected: boolean; remoteCount: number; reconcileError: number };
  combat: { phase: number; health: number; weapon: string | null; ammo: number };
}
const getState = (p: Page) =>
  p.evaluate(() => (window as unknown as { __NITRO__: { getState: () => Dbg } }).__NITRO__.getState()) as Promise<Dbg>;

async function hold(page: Page, keys: string[], ms: number): Promise<void> {
  for (const k of keys) await page.keyboard.down(k);
  await sleep(ms);
  for (const k of keys) await page.keyboard.up(k);
}

// Measure real requestAnimationFrame pacing inside the page over `ms`.
// Passed as a raw string to dodge tsx/esbuild's __name helper injection.
async function measureFrames(page: Page, ms: number): Promise<{ fps: number; worstMs: number; jank: number }> {
  const body = `new Promise((resolve) => {
    var times = []; var last = performance.now(); var start = last;
    var tick = function(now){
      times.push(now - last); last = now;
      if (now - start < ${ms}) requestAnimationFrame(tick);
      else {
        var worst = Math.max.apply(null, times);
        var jank = times.filter(function(t){ return t > 32; }).length;
        resolve({ fps: (times.length / (now - start)) * 1000, worstMs: worst, jank: jank });
      }
    };
    requestAnimationFrame(tick);
  })`;
  return page.evaluate(body) as Promise<{ fps: number; worstMs: number; jank: number }>;
}

async function loadClient(browser: Browser, url: string, errors: string[]): Promise<Page> {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
    if (m.type() === 'info' && m.text().includes('[net]')) console.log('  page:', m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(
    () => (window as unknown as { __NITRO__?: { ready: boolean } }).__NITRO__?.ready,
    { timeout: 15000 },
  );
  return page;
}

async function run(label: string, withServer: boolean, gamePort: number, webPort: number): Promise<void> {
  console.log(`\n========== ${label} ==========`);
  const procs: ChildProcess[] = [];
  const spawnP = (cmd: string, args: string[], env: Record<string, string>) => {
    const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore', detached: true });
    procs.push(p);
    return p;
  };
  if (withServer) {
    spawnP('npx', ['tsx', 'apps/game-server/src/server.ts'], {
      PORT: String(gamePort),
      NITRO_MIN_PLAYERS: '1',
      NITRO_COUNTDOWN_S: '3',
    });
  }
  spawnP('npx', ['vite', 'apps/client', '--port', String(webPort), '--strictPort'], {
    VITE_WS_URL: `ws://localhost:${gamePort}`,
  });

  const errors: string[] = [];
  let browser: Browser | undefined;
  try {
    await sleep(5000);
    browser = await chromium.launch();
    const page = await loadClient(browser, `http://localhost:${webPort}/`, errors);
    await sleep(5000); // connect + countdown → PLAYING

    const s0 = await getState(page);
    console.log(`  connected=${s0.net.connected} phase=${s0.combat.phase} weapon=${s0.combat.weapon}`);

    // Frame pacing while idle
    const idle = await measureFrames(page, 2000);
    console.log(`  IDLE   fps=${idle.fps.toFixed(1)} worstFrame=${idle.worstMs.toFixed(1)}ms jank(>32ms)=${idle.jank}`);

    // Frame pacing while driving
    await page.keyboard.down('KeyW');
    const drive = await measureFrames(page, 3000);
    await page.keyboard.up('KeyW');
    console.log(`  DRIVE  fps=${drive.fps.toFixed(1)} worstFrame=${drive.worstMs.toFixed(1)}ms jank(>32ms)=${drive.jank}`);
    const sD = await getState(page);
    console.log(`  reconcileError=${sD.net.reconcileError.toFixed(3)} speed=${sD.speed.toFixed(1)}`);

    // Screenshot to inspect "glare"/lighting
    const shot = join(ROOT, `.claude/screenshots/repro-${withServer ? 'online' : 'offline'}.png`);
    await page.screenshot({ path: shot });
    console.log(`  screenshot → ${shot}`);

    // Weapon test: drive onto nearest pickup, then fire
    const pickups = [
      { x: -8, z: -8 }, { x: 8, z: 8 }, { x: 0, z: 12 },
      { x: -12, z: 0 }, { x: 12, z: 0 }, { x: 0, z: -12 },
    ];
    const s1 = await getState(page);
    const near = pickups.sort(
      (p, q) => Math.hypot(p.x - s1.kart.x, p.z - s1.kart.z) - Math.hypot(q.x - s1.kart.x, q.z - s1.kart.z),
    )[0];
    const start = Date.now();
    while (Date.now() - start < 12000) {
      const s = await getState(page);
      if (s.combat.weapon) break;
      const dx = near.x - s.kart.x;
      const dz = near.z - s.kart.z;
      if (Math.hypot(dx, dz) < 1.2) break;
      const desired = Math.atan2(dx, -dz);
      let err = desired - s.heading;
      while (err > Math.PI) err -= 2 * Math.PI;
      while (err < -Math.PI) err += 2 * Math.PI;
      const steer = err > 0.15 ? ['KeyD'] : err < -0.15 ? ['KeyA'] : [];
      await hold(page, ['KeyW', ...steer], 120);
    }
    const sW = await getState(page);
    console.log(`  after pickup run: weapon=${sW.combat.weapon} ammo=${sW.combat.ammo}`);
    if (sW.combat.weapon) {
      const before = sW.combat.ammo;
      await hold(page, ['KeyF'], 400);
      await sleep(600);
      const sF = await getState(page);
      console.log(`  FIRE: ammo ${before} → ${sF.combat.ammo} weapon ${sF.combat.weapon} → ${sF.combat.weapon === null || sF.combat.ammo < before ? 'WEAPON WORKS' : 'NO EFFECT'}`);
    } else {
      console.log(`  WEAPONS: could not obtain a weapon (${withServer ? 'server up' : 'OFFLINE — no combat authority'})`);
    }

    console.log(`  console/page errors: ${errors.length}`);
    for (const e of errors.slice(0, 8)) console.log('    ' + e);
  } catch (e) {
    console.log(`  FATAL ${String(e)}`);
  } finally {
    if (browser) await browser.close();
    for (const p of procs) {
      try {
        if (p.pid) process.kill(-p.pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
    }
    await sleep(500);
  }
}

async function main(): Promise<void> {
  await run('ONLINE (server + client — normal npm run dev)', true, 3044, 5177);
  await run('OFFLINE (client only — server not running)', false, 3055, 5178);
}

main().catch((e) => {
  console.error('repro fatal:', e);
  process.exit(1);
});
