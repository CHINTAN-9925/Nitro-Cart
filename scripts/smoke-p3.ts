/**
 * Phase 3 combat smoke test. Boots the real game-server and drives ONE headless
 * client through the full combat pipeline against real authority:
 *   join → match starts (FSM) → navigate to a crate (pickup) → fire →
 *   splash-damage self on the central block → death → respawn.
 *
 * It exercises the extended binary protocol, the match lifecycle, pickups,
 * weapons, damage, and death/respawn without a browser. Run:
 *   npx tsx scripts/smoke-p3.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import {
  MatchPhase,
  MsgTag,
  SCRAPYARD,
  WeaponType,
  decodeDeath,
  decodeMatchState,
  decodePickupCollected,
  decodePlayerJoined,
  decodeRespawn,
  decodeShotFired,
  decodeSnapshot,
  encodeInput,
  readTag,
  type WirePlayer,
} from '@nitro-clash/shared';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const PORT = 3021;

const results: { name: string; ok: boolean; note: string }[] = [];
function check(name: string, ok: boolean, note = ''): void {
  results.push({ name, ok, note });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${note ? '  — ' + note : ''}`);
}

async function main(): Promise<void> {
  const server = spawn('npx', ['tsx', 'apps/game-server/src/server.ts'], {
    cwd: ROOT,
    // Force missiles so the single-client self-splash death path is deterministic.
    env: { ...process.env, PORT: String(PORT), NITRO_MIN_PLAYERS: '1', NITRO_TEST_WEAPON: 'missile' },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true, // own process group so we can kill the whole tree (tsx child)
  });
  server.stdout.on('data', (d) => process.stdout.write(`[srv] ${d}`));
  server.stderr.on('data', (d) => process.stderr.write(`[srv-err] ${d}`));

  try {
    await waitFor(() => canConnect(PORT), 8000, 'server listen');
    await runClient();
  } finally {
    kill(server);
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

async function runClient(): Promise<void> {
  const ws = new WebSocket(`ws://localhost:${PORT}`);
  ws.binaryType = 'arraybuffer';

  let myNetId = -1;
  let phase = MatchPhase.WAITING;
  let mine: WirePlayer | null = null;
  let pickups: { id: number; active: boolean }[] = [];
  let projectilesSeen = false;
  let projectilesArrayPresent = false;
  let pickupCollected = false;
  let shotFired = false;
  let lowestHealth = 100;
  let deathSeen = false;
  let respawnSeen = false;

  ws.on('message', (data: ArrayBuffer | Buffer) => {
    const buf = toAB(data);
    switch (readTag(buf)) {
      case MsgTag.PlayerJoined: {
        const j = decodePlayerJoined(buf);
        if (j.isYou) myNetId = j.netId;
        break;
      }
      case MsgTag.MatchState:
        phase = decodeMatchState(buf).phase;
        break;
      case MsgTag.Snapshot: {
        const s = decodeSnapshot(buf);
        mine = s.players.find((p) => p.netId === myNetId) ?? null;
        projectilesArrayPresent = Array.isArray(s.projectiles);
        if ((s.projectiles?.length ?? 0) > 0) projectilesSeen = true;
        pickups = (s.pickups ?? []).map((p) => ({ id: p.id, active: p.active }));
        if (mine) lowestHealth = Math.min(lowestHealth, mine.health);
        break;
      }
      case MsgTag.PickupCollected:
        decodePickupCollected(buf);
        pickupCollected = true;
        break;
      case MsgTag.ShotFired:
        decodeShotFired(buf);
        shotFired = true;
        break;
      case MsgTag.Death:
        if (decodeDeath(buf).victimNetId === myNetId) deathSeen = true;
        break;
      case MsgTag.Respawn:
        if (decodeRespawn(buf).netId === myNetId) respawnSeen = true;
        break;
    }
  });

  await new Promise<void>((res, rej) => {
    ws.on('open', () => res());
    ws.on('error', rej);
  });

  await waitFor(() => myNetId >= 0, 3000, 'join');
  check('3.0/3.6 join + player id', myNetId >= 0, `netId=${myNetId}`);

  // Drive loop: send an input every ~33ms. A tiny steering controller aims the
  // kart at the current target; the harness updates `target` as it progresses.
  let seq = 0;
  let target: { x: number; z: number } | null = null;
  let fire = false;
  const drive = setInterval(() => {
    let throttle = 0;
    let steering = 0;
    if (target && mine) {
      const dx = target.x - mine.position.x;
      const dz = target.z - mine.position.z;
      const desired = Math.atan2(-dx, -dz);
      const err = wrap(desired - mine.yaw);
      steering = clamp(-err * 1.6, -1, 1);
      throttle = 1;
    }
    ws.send(
      encodeInput({ seq: ++seq, timestamp: Date.now(), throttle, steering, brake: false, fire, aimAngle: 0 }),
    );
  }, 33);

  // Wait for PLAYING (FSM ran WAITING → COUNTDOWN → PLAYING).
  await waitFor(() => phase === MatchPhase.PLAYING, 16000, 'match start');
  check('3.6 match reaches PLAYING', phase === MatchPhase.PLAYING);
  check('3.0 snapshot carries projectiles[] + pickups[]', projectilesArrayPresent && pickups.length > 0, `pickups=${pickups.length}`);

  // Navigate to the nearest active pickup until we hold a weapon.
  const gotWeapon = await driveToPickupUntilArmed(() => mine, () => pickups, (t) => (target = t), 20000);
  check('3.1 pickup grants a weapon', gotWeapon && mine?.weapon != null, `weapon=${mine?.weapon ?? 'none'}`);
  check('3.1 PickupCollected event received', pickupCollected);
  check('3.1 collected crate went inactive', pickups.some((p) => !p.active));

  // Combat loop: keep acquiring weapons and self-damaging with missile/mine
  // (splash hits the owner too) until dead. Non-damaging weapons are discarded
  // by firing. This drives the full weapon → damage → death → respawn path with
  // a single client and a random weapon pool.
  const setFire = (v: boolean) => (fire = v);
  const setTarget = (t: { x: number; z: number } | null) => (target = t);
  const deadline = Date.now() + 95000;
  while (!deathSeen && Date.now() < deadline) {
    if (!mine?.weapon) {
      await driveToPickupUntilArmed(() => mine, () => pickups, setTarget, 15000);
      continue;
    }
    const w = mine.weapon;
    if (w === WeaponType.MISSILE) {
      // Drive INTO the central block and keep pressing so the muzzle sits at the
      // wall — firing then splashes the kart itself for a consistent hit.
      setTarget({ x: 0, z: 0 });
      await waitFor(() => !!mine && Math.hypot(mine.position.x, mine.position.z) < 3.6, 12000, 'reach center').catch(() => {});
      await sleep(120);
      setFire(true);
      await waitFor(() => mine?.weapon == null, 2500, 'missile fired').catch(() => {});
      setFire(false);
    } else if (w === WeaponType.MINE) {
      setTarget(null);
      setFire(true);
      await sleep(140);
      setFire(false);
      await sleep(1700); // sit on it: arms (1s) then self-triggers
    } else {
      // Discard non-self-damaging weapon by firing it out.
      setTarget(null);
      setFire(true);
      await waitFor(() => mine?.weapon == null, 5000, 'discard weapon').catch(() => {});
      setFire(false);
    }
  }

  // A point-blank missile spawns + explodes between two ~15Hz snapshots, so it
  // may never appear on the wire — but self-splash damage proves it fired.
  const fired = shotFired || projectilesSeen || lowestHealth < 100;
  check('3.2/3.3 weapon fires', fired, shotFired ? 'hitscan+' : projectilesSeen ? 'projectile-on-wire' : 'splash-damage');
  check('3.2 damage applied (health dropped)', lowestHealth < 100, `min health=${lowestHealth}`);
  check('3.5 death occurs', deathSeen, `min health=${lowestHealth}`);

  setFire(false);
  setTarget(null);
  if (deathSeen) {
    await waitFor(() => respawnSeen, 6000, 'respawn').catch(() => {});
    check('3.5 respawn after death', respawnSeen);
  }

  clearInterval(drive);
  ws.close();
}

/** Repeatedly steer to the nearest active pickup until the player is armed. */
async function driveToPickupUntilArmed(
  getMine: () => WirePlayer | null,
  getPickups: () => { id: number; active: boolean }[],
  setTarget: (t: { x: number; z: number } | null) => void,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mine = getMine();
    if (mine?.weapon != null) return true;
    if (mine) {
      const active = getPickups().filter((p) => p.active);
      let best: { x: number; z: number } | null = null;
      let bestD = Infinity;
      for (const p of active) {
        const sp = SCRAPYARD.pickupSpawns[p.id];
        const d = Math.hypot(sp.x - mine.position.x, sp.z - mine.position.z);
        if (d < bestD) {
          bestD = d;
          best = { x: sp.x, z: sp.z };
        }
      }
      setTarget(best);
    }
    await sleep(60);
  }
  return getMine()?.weapon != null;
}

// ---- helpers ----
function toAB(data: ArrayBuffer | Buffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  return new Uint8Array(data).buffer;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
function wrap(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
async function waitFor(cond: () => boolean | Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cond()) return;
    await sleep(50);
  }
  throw new Error(`timeout waiting for ${what}`);
}
function canConnect(port: number): Promise<boolean> {
  return new Promise((res) => {
    const ws = new WebSocket(`ws://localhost:${port}`);
    ws.on('open', () => {
      ws.close();
      res(true);
    });
    ws.on('error', () => res(false));
  });
}
function kill(p: ChildProcess): void {
  try {
    if (p.pid) process.kill(-p.pid, 'SIGKILL'); // kill the whole process group
  } catch {
    try {
      p.kill('SIGKILL');
    } catch {
      /* ignore */
    }
  }
}

// avoid unused-import lint on WeaponType (documents the pool under test)
void WeaponType.MISSILE;

main().catch((err) => {
  console.error('smoke-p3 fatal:', err);
  process.exit(1);
});
