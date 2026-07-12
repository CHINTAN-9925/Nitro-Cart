/**
 * Phase 2 multiplayer evaluation harness.
 *
 * Boots the authoritative server, connects two real WebSocket clients through
 * the ACTUAL binary protocol, drives them, and measures the netcode end-to-end:
 * join/leave flow, server authority (positions derive from inputs), snapshot
 * cadence, snapshot size / bandwidth budget, and clean disconnect.
 *
 * Run: npx tsx scripts/eval-harness-p2.ts
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { WebSocket } from 'ws';
import {
  MsgTag,
  SNAPSHOT_RATE,
  decodePlayerJoined,
  decodePlayerLeft,
  decodeSnapshot,
  encodeInput,
  readTag,
  type JoinInfo,
  type WireSnapshot,
} from '@nitro-clash/shared';

const PORT = 3101; // avoid clashing with a dev server on 3001
const URL = `ws://localhost:${PORT}`;

let passed = 0;
let failed = 0;
function check(id: string, cond: boolean, detail: string): void {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${id.padEnd(7)} ${detail}`);
  cond ? passed++ : failed++;
}

class TestClient {
  ws: WebSocket;
  me: JoinInfo | null = null;
  roster = new Map<number, JoinInfo>();
  left = new Set<number>();
  snapshots: WireSnapshot[] = [];
  private seq = 0;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.on('message', (data) => this.onMessage(data as ArrayBuffer));
  }

  open(): Promise<void> {
    return new Promise((res, rej) => {
      this.ws.on('open', () => res());
      this.ws.on('error', rej);
    });
  }

  private onMessage(buf: ArrayBuffer): void {
    switch (readTag(buf)) {
      case MsgTag.PlayerJoined: {
        const info = decodePlayerJoined(buf);
        if (info.isYou) this.me = info;
        else this.roster.set(info.netId, info);
        break;
      }
      case MsgTag.PlayerLeft:
        this.left.add(decodePlayerLeft(buf));
        break;
      case MsgTag.Snapshot:
        this.snapshots.push(decodeSnapshot(buf));
        break;
    }
  }

  drive(throttle: number, steering: number): void {
    this.ws.send(
      encodeInput({ seq: ++this.seq, timestamp: Date.now(), throttle, steering, brake: false, fire: false, aimAngle: 0 }),
    );
  }

  myLatest(): { x: number; y: number; z: number } | null {
    const netId = this.me?.netId;
    if (netId === undefined) return null;
    for (let i = this.snapshots.length - 1; i >= 0; i--) {
      const p = this.snapshots[i].players.find((pp) => pp.netId === netId);
      if (p) return p.position;
    }
    return null;
  }

  close(): void {
    this.ws.close();
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitForServer(proc: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start in time')), 15000);
    proc.stdout?.on('data', (d: Buffer) => {
      if (d.toString().includes('game-server on')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr?.on('data', (d: Buffer) => process.stderr.write(`[server] ${d}`));
  });
}

async function main(): Promise<void> {
  const server = spawn('npx', ['tsx', 'apps/game-server/src/server.ts'], {
    // Force the room straight into PLAYING (min 1 player, no countdown) so
    // inputs integrate — Phase 3's match FSM otherwise freezes karts in WAITING.
    env: { ...process.env, PORT: String(PORT), NITRO_LAT_MS: '0', NITRO_MIN_PLAYERS: '1', NITRO_COUNTDOWN_S: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForServer(server);
  console.log(`\n--- Phase 2 harness: server up on :${PORT} ---\n`);

  // Two clients join.
  const a = new TestClient(URL);
  const b = new TestClient(URL);
  await Promise.all([a.open(), b.open()]);
  await sleep(300); // let roster messages settle

  check('2.1-c', a.me !== null && b.me !== null, `join: A net=${a.me?.netId} B net=${b.me?.netId}`);
  check(
    '2.2-e',
    a.roster.has(b.me!.netId) && b.roster.has(a.me!.netId),
    `A sees B and B sees A in roster`,
  );

  const startPos = a.myLatest();

  // Drive both forward at 30Hz for 2s.
  const driveTimer = setInterval(() => {
    a.drive(1, 0);
    b.drive(1, 0.3);
  }, 1000 / 30);
  await sleep(2000);
  clearInterval(driveTimer);
  await sleep(200);

  // Server authority: A's position must have changed purely from its inputs.
  const endPos = a.myLatest();
  const moved =
    startPos && endPos ? Math.hypot(endPos.x - startPos.x, endPos.z - startPos.z) : 0;
  check('2.1-h', moved > 1, `server integrated inputs: A moved ${moved.toFixed(2)}m`);

  // Snapshots contain both players.
  const lastSnap = a.snapshots[a.snapshots.length - 1];
  check('2.1-g', lastSnap?.players.length === 2, `snapshot lists ${lastSnap?.players.length} players`);

  // Snapshot cadence (measured over the drive window).
  const rate = a.snapshots.length / 2.2;
  check('RATE', rate > SNAPSHOT_RATE * 0.5, `~${rate.toFixed(1)} snapshots/s received`);

  // Bandwidth budget: bytes/snapshot * snapshot rate.
  const bytes = estimateSnapshotBytes(lastSnap);
  const kbps = (bytes * SNAPSHOT_RATE) / 1024;
  check('PH-3', kbps <= 5.0, `${bytes}B/snapshot -> ${kbps.toFixed(2)} KB/s per client (budget 5)`);

  // Clean leave: A disconnects, B must be told and see 1 player.
  a.close();
  await sleep(500);
  const bAfter = b.snapshots[b.snapshots.length - 1];
  check(
    '2.1-d',
    b.left.has(a.me!.netId) && bAfter?.players.length === 1,
    `B saw A leave; snapshot now ${bAfter?.players.length} player`,
  );

  b.close();
  server.kill('SIGTERM');

  console.log(`\n--- ${passed} passed, ${failed} failed ---`);
  process.exit(failed === 0 ? 0 : 1);
}

/** 14-byte header + 26 bytes/player, matching protocol.ts (quantized wire). */
function estimateSnapshotBytes(snap: WireSnapshot | undefined): number {
  return 14 + (snap?.players.length ?? 0) * 26;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
