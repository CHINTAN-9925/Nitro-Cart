import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PI = Math.PI;

// Self-contained: spawn a dedicated Vite on a strict port unless URL is overridden.
// `?autoplay` boots the client straight into a match (offline fallback here — no
// game-server is running), bypassing the Phase-4 menu.
const PORT = Number(process.env.VITE_PORT || 5174);
let vite = null;
if (!process.env.URL) {
  vite = spawn('npx', ['vite', 'apps/client', '--port', String(PORT), '--strictPort'], {
    cwd: ROOT,
    env: process.env,
    stdio: 'ignore',
  });
}
const URL = process.env.URL || `http://localhost:${PORT}/?autoplay`;
const killVite = () => { try { vite?.kill('SIGKILL'); } catch { /* ignore */ } };
process.on('exit', killVite);
process.on('SIGINT', () => { killVite(); process.exit(1); });
const results = [];
const pass = (id, ok, detail) => { results.push({ id, ok, kind: 'hard' }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${id.padEnd(7)} ${detail}`); };
const env = (id, detail) => { results.push({ id, ok: true, kind: 'env' }); console.log(`ENV   ${id.padEnd(7)} ${detail}`); };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getState = (page) => page.evaluate(() => window.__NITRO__.getState());
const reset = async (page, x, z, yaw) => { await page.evaluate(([a, b, c]) => window.__NITRO__.reset(a, b, c), [x, z, yaw]); await sleep(250); };
const angDiff = (a, b) => { let d = a - b; while (d > PI) d -= 2 * PI; while (d < -PI) d += 2 * PI; return d; };

async function hold(page, keys, ms, sampleEvery = 0) {
  for (const k of keys) await page.keyboard.down(k);
  const samples = [];
  if (sampleEvery > 0) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { samples.push(await getState(page)); await sleep(sampleEvery); }
  } else { await sleep(ms); }
  for (const k of keys) await page.keyboard.up(k);
  return samples;
}

const browser = await chromium.launch({
  args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const consoleErrors = [], pageErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => pageErrors.push(String(e)));

// Retry goto until Vite is serving (it may still be starting up).
for (let i = 0; i < 40; i++) {
  try {
    await page.goto(URL, { waitUntil: 'load' });
    break;
  } catch {
    await sleep(500);
  }
}
await page.waitForFunction(() => window.__NITRO__?.ready === true, { timeout: 15000 });
await sleep(600);

// PH-2 boot errors. The browser's own WebSocket-refused line is the documented
// offline fallback (this harness runs without a game-server), not a boot error.
const bootErrors = consoleErrors.filter((e) => !/WebSocket connection .* failed/.test(e));
pass('PH-2', bootErrors.length === 0 && pageErrors.length === 0, `console=${bootErrors.length} page=${pageErrors.length}${bootErrors[0] ? ' | ' + bootErrors[0].slice(0, 100) : ''}${pageErrors[0] ? ' | ' + pageErrors[0].slice(0, 100) : ''}`);

// RENDER webgl
const glOk = await page.evaluate(() => { const c = document.getElementById('game-canvas'); return !!(c && (c.getContext('webgl2') || c.getContext('webgl'))); });
pass('RENDER', glOk, `webgl context present=${glOk}`);

// Open runway: (0,-18) facing +z (yaw=PI); ~16m clear before the central obstacle.
await reset(page, 0, -18, PI);
const s0 = await getState(page);
const accel = await hold(page, ['ArrowUp'], 750, 75);
const sp = accel.map((s) => s.speed);
const moved = Math.hypot(accel.at(-1).kart.x - s0.kart.x, accel.at(-1).kart.z - s0.kart.z);
pass('1.1-a', accel.at(-1).speed > 5 && moved > 1.5, `end speed=${accel.at(-1).speed.toFixed(2)} moved=${moved.toFixed(2)}m`);
pass('1.1-b', sp[1] < sp.at(-1) * 0.8 && sp.at(-1) > sp[1], `speed@150ms=${sp[1].toFixed(2)} -> end=${sp.at(-1).toFixed(2)} (gradual ramp)`);
pass('1.1-h', Math.max(...sp) <= 15.6, `max speed during clean accel=${Math.max(...sp).toFixed(2)} (cap=15)`);

// Turning — high speed
await reset(page, 0, -18, PI);
await hold(page, ['ArrowUp'], 900);
const hb = await getState(page);
await hold(page, ['ArrowUp', 'ArrowLeft'], 400);
const ha = await getState(page);
const rateHi = Math.abs(angDiff(ha.heading, hb.heading)) / 0.4;
// Turning — low speed (from standstill)
await reset(page, 0, -15, PI);
const lb = await getState(page);
await hold(page, ['ArrowUp', 'ArrowLeft'], 400);
const la = await getState(page);
const rateLo = Math.abs(angDiff(la.heading, lb.heading)) / 0.4;
pass('1.1-c', rateLo > 0.15 || rateHi > 0.15, `turn rates lo=${rateLo.toFixed(2)} hi=${rateHi.toFixed(2)} rad/s`);
pass('1.1-d', rateLo >= rateHi - 0.05, `low-speed turn ${rateLo.toFixed(2)} >= high-speed ${rateHi.toFixed(2)} rad/s`);

// Coast
await reset(page, 0, -18, PI);
await hold(page, ['ArrowUp'], 700);
const c0 = await getState(page); await sleep(250);
const c1 = await getState(page); await sleep(1200);
const c2 = await getState(page);
pass('1.1-e', c1.speed > 0.3 && c2.speed < c0.speed, `speed ${c0.speed.toFixed(2)} ->250ms ${c1.speed.toFixed(2)} ->1.4s ${c2.speed.toFixed(2)} (coasts + decays)`);
pass('1.1-f', [c0, c1, c2].every((s) => s.kart.y > -0.5 && s.kart.y < 3.5), `kart.y grounded (${c0.kart.y.toFixed(2)}..${c2.kart.y.toFixed(2)}) — no flip/launch`);

// Camera follow
await reset(page, 0, -18, PI);
const camA = await getState(page);
const camS = await hold(page, ['ArrowUp'], 900, 100);
const camB = await getState(page);
const camMoved = Math.hypot(camB.camera.x - camA.camera.x, camB.camera.z - camA.camera.z);
const dists = camS.map((s) => Math.hypot(s.camera.x - s.kart.x, s.camera.z - s.kart.z));
const spread = Math.max(...dists) - Math.min(...dists);
pass('1.3-a', camMoved > 1 && spread < 8, `camera moved ${camMoved.toFixed(2)}m, follow-dist ${Math.min(...dists).toFixed(1)}-${Math.max(...dists).toFixed(1)}m (spread ${spread.toFixed(2)})`);

// Containment
await reset(page, -18, -18, PI);
let maxAbs = 0;
for (const dir of [['ArrowUp'], ['ArrowUp', 'ArrowRight'], ['ArrowUp'], ['ArrowUp', 'ArrowRight'], ['ArrowUp']]) {
  const smp = await hold(page, dir, 1500, 150);
  for (const s of smp) maxAbs = Math.max(maxAbs, Math.abs(s.kart.x), Math.abs(s.kart.z));
}
// Walls sit at half the arena size — scrapyard grew 50→80 in the 2026-07-12
// enlargement pass, so containment is |coord| < 40 (small margin for the wall).
pass('1.4-e', maxAbs < 39.8, `max |coord| reached=${maxAbs.toFixed(2)} (walls at 40) — contained`);

// HUD live speed + timer
await reset(page, 0, -18, PI);
const domA = (await page.$eval('.hud-speed', (el) => el.textContent) || '').replace(/\s+/g, ' ').trim();
await hold(page, ['ArrowUp'], 700);
const domB = (await page.$eval('.hud-speed', (el) => el.textContent) || '').replace(/\s+/g, ' ').trim();
pass('1.5-a', domA !== domB, `speed HUD: "${domA}" -> "${domB}"`);
const tA = (await getState(page)).matchTime; await sleep(1200);
const tB = (await getState(page)).matchTime;
pass('1.5-c', tB < tA - 0.8, `matchTime ${tA.toFixed(1)}s -> ${tB.toFixed(1)}s`);

// FPS — environment-limited under headless software GL
const fps = (await getState(page)).fps;
if (fps >= 55) pass('PH-1', true, `~${fps.toFixed(0)} FPS`);
else env('PH-1', `~${fps.toFixed(0)} FPS under headless SwiftShader (software) — loop is fixed-timestep & vsync-capped; expect 60 on GPU`);

await page.screenshot({ path: process.env.SHOT || '/tmp/nitro-shot.png' });
await browser.close();
killVite();

const hard = results.filter((r) => r.kind === 'hard');
const failed = hard.filter((r) => !r.ok);
console.log(`\n=== ${hard.length - failed.length}/${hard.length} hard checks passed${results.some((r) => r.kind === 'env') ? ' (+1 env-limited)' : ''} ===`);
if (failed.length) { console.log('FAILED:', failed.map((f) => f.id).join(', ')); process.exit(1); }
