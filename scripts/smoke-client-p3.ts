/**
 * Headless browser smoke: boots the game-server + Vite dev server, loads the
 * real client in Chromium, drives briefly, and asserts the combat client wiring
 * comes up with no console errors and live combat debug state.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const GAME_PORT = 3022;
const WEB_PORT = 5199;

async function main(): Promise<void> {
  const procs: ChildProcess[] = [];
  const spawnP = (cmd: string, args: string[], env: Record<string, string>) => {
    const p = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: 'ignore', detached: true });
    procs.push(p);
    return p;
  };

  spawnP('npx', ['tsx', 'apps/game-server/src/server.ts'], {
    PORT: String(GAME_PORT),
    NITRO_MIN_PLAYERS: '1',
    NITRO_COUNTDOWN_S: '0',
  });
  spawnP('npx', ['vite', 'apps/client', '--port', String(WEB_PORT), '--strictPort'], {
    VITE_WS_URL: `ws://localhost:${GAME_PORT}`,
  });

  const errors: string[] = [];
  let ok = false;
  try {
    await sleep(4500); // let both dev servers come up
    const browser = await chromium.launch();
    const page = await browser.newPage();
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    page.on('pageerror', (e) => errors.push(String(e)));

    await page.goto(`http://localhost:${WEB_PORT}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => (window as unknown as { __NITRO__?: { ready: boolean } }).__NITRO__?.ready, {
      timeout: 15000,
    });
    await sleep(3000); // run a few seconds (connect, join, snapshots, render)

    const state = await page.evaluate(() =>
      (window as unknown as { __NITRO__: { getState: () => unknown } }).__NITRO__.getState(),
    );
    console.log('client debug state:', JSON.stringify(state, null, 2));

    const s = state as { net: { connected: boolean }; combat: { phase: number; health: number } };
    ok = s.net.connected && s.combat.health === 100;
    console.log(`${ok ? 'PASS' : 'FAIL'}  client connected + combat state present`);
    console.log(`${errors.length === 0 ? 'PASS' : 'FAIL'}  no console errors (${errors.length})`);
    if (errors.length) console.log('errors:', errors.slice(0, 5));
    await browser.close();
  } finally {
    for (const p of procs) {
      try {
        if (p.pid) process.kill(-p.pid, 'SIGKILL');
      } catch {
        /* ignore */
      }
    }
  }

  process.exit(ok && errors.length === 0 ? 0 : 1);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

main().catch((e) => {
  console.error('client smoke fatal:', e);
  process.exit(1);
});
