import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium, type Page } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Dbg = { kart: { x: number; z: number }; speed: number; net: { reconcileError: number } };
const st = (p: Page) => p.evaluate(() => (window as unknown as { __NITRO__: { getState: () => Dbg } }).__NITRO__.getState()) as Promise<Dbg>;
const reset = (p: Page, x: number, z: number, yaw: number) =>
  p.evaluate(([a, b, c]) => (window as unknown as { __NITRO__: { reset: (x: number, z: number, y: number) => void } }).__NITRO__.reset(a, b, c), [x, z, yaw]);

async function scenario(label: string, withServer: boolean, gp: number, wp: number): Promise<void> {
  const procs: ChildProcess[] = [];
  const sp = (cmd: string, args: string[], env: Record<string, string>, showDiag = false) => {
    const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: showDiag ? ['ignore', 'pipe', 'ignore'] : 'ignore', detached: true });
    if (showDiag && p.stdout) p.stdout.on('data', (d: Buffer) => { const s = d.toString(); if (s.includes('DIAG')) process.stdout.write('  ' + s); });
    procs.push(p);
  };
  if (withServer) sp('npx', ['tsx', 'apps/game-server/src/server.ts'], { PORT: String(gp), NITRO_MIN_PLAYERS: '1', NITRO_COUNTDOWN_S: '3' }, true);
  sp('npx', ['vite', 'apps/client', '--port', String(wp), '--strictPort'], { VITE_WS_URL: `ws://localhost:${gp}` });
  try {
    await sleep(5000);
    const b = await chromium.launch();
    const p = await b.newPage();
    if (withServer) p.on('console', (m) => { const t = m.text(); if (t.includes('[DIAG]')) console.log('   ' + t); });
    await p.goto(`http://localhost:${wp}/`, { waitUntil: 'load' });
    await p.waitForFunction(() => (window as unknown as { __NITRO__?: { ready: boolean } }).__NITRO__?.ready, { timeout: 15000 });
    await sleep(5000);
    // Teleport to open ground facing +? drive north (KeyW) from an open spot
    // NO reset — spawn naturally (client & server agree on spawn). Spawns face
    // the arena centre; the ~10m from a corner spawn toward centre is open
    // space (the centre obstacles are further in), so a short forward drive
    // measures reconcile during genuine open-field motion, no collisions.
    const a = await st(p);
    const series: number[] = [];
    const meshZ: number[] = [];
    await p.keyboard.down('KeyW');
    await sleep(300); // let it get moving
    for (let i = 0; i < 40; i++) { await sleep(70); const s = await st(p); series.push(Math.abs(s.net.reconcileError)); meshZ.push(s.kart.z); }
    await p.keyboard.up('KeyW');
    const c = await st(p);
    const moved = Math.hypot(c.kart.x - a.kart.x, c.kart.z - a.kart.z);
    // RENDERED (mesh) progress per 70ms — this is what the player actually sees.
    // Smooth driving = steady deltas; jitter = deltas bouncing between ~0 and 2x.
    const prog = meshZ.slice(1).map((z, i) => Math.abs(z - meshZ[i]));
    const maxRec = Math.max(...series);
    const snaps = series.filter((e) => e > 0.5).length;
    const mean = series.reduce((s, e) => s + e, 0) / series.length;
    console.log(`${label}: moved=${moved.toFixed(1)}m endSpeed=${c.speed.toFixed(1)} | steady reconcile: mean=${mean.toFixed(3)} max=${maxRec.toFixed(3)} hardSnaps=${snaps}/${series.length} ${snaps > 0 ? '⚠' : '✓'}`);
    console.log(`    err series: ${series.map((e) => e.toFixed(2)).join(' ')}`);
    console.log(`    progress/70ms: ${prog.map((e) => e.toFixed(2)).join(' ')}`);
    await b.close();
  } finally {
    for (const q of procs) { try { if (q.pid) process.kill(-q.pid, 'SIGKILL'); } catch { /* */ } }
    await sleep(500);
  }
}

async function main(): Promise<void> {
  await scenario('OFFLINE drive', false, 3066, 5166);
  await scenario('ONLINE drive ', true, 3067, 5167);
}
main().catch((e) => { console.error(e); process.exit(1); });
