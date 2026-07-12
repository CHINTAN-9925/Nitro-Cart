import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import RAPIER from '@dimforge/rapier3d-compat';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import { MAP_IDS, SNAPSHOT_RATE, TICK_INTERVAL, TICK_RATE, encodeInput } from '@nitro-clash/shared';
import { GameRoom } from './GameRoom';

/** Parse the optional `?accountId=...&name=...` identity a client attaches so
 *  finished matches can be reported against real backend accounts. */
function parseIdentity(req: IncomingMessage): { accountId?: string; displayName?: string } {
  try {
    const url = new URL(req.url ?? '', 'http://localhost');
    const accountId = url.searchParams.get('accountId') ?? undefined;
    const displayName = url.searchParams.get('name') ?? undefined;
    return { accountId, displayName };
  } catch {
    return {};
  }
}

const PORT = Number(process.env.PORT ?? 3001);

// ---- Rooms ----
// The server hosts many GameRooms: one always-on public room (matchmade /
// autoplay traffic, exactly the old single-room behavior) plus ephemeral
// private "party" rooms created over HTTP and joined by code (`?room=CODE`).

const PUBLIC_CODE = 'PUBLIC';
/** Grace before an empty party room is torn down — covers the gap between the
 *  host creating the party over HTTP and their WebSocket actually connecting,
 *  plus everyone briefly disconnecting on a reload. */
const PARTY_EMPTY_TTL_MS = 60_000;

interface RoomEntry {
  room: GameRoom;
  isParty: boolean;
  /** Epoch ms the party became empty (null while occupied); TTL cleanup key. */
  emptySince: number;
  /** Host-chosen match length (parties only; undefined = mode default). */
  durationS?: number;
}

/** Host-pickable party match lengths (seconds). */
const PARTY_DURATION_MIN_S = 60;
const PARTY_DURATION_MAX_S = 600;

const rooms = new Map<string, RoomEntry>();

/** 5-char party code from an alphabet without look-alikes (0/O, 1/I). */
function makePartyCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (;;) {
    let code = '';
    for (let i = 0; i < 5; i++) code += alphabet[Math.floor(Math.random() * alphabet.length)];
    if (!rooms.has(code)) return code;
  }
}

// ---- Party HTTP API (same port as the ws server) ----

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Dev CORS: the Vite client (:5173) calls this origin (:3001) directly.
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url ?? '/', 'http://localhost');

  // Create a party: returns the join code. Body: { map?: string, durationS?: number }.
  if (req.method === 'POST' && url.pathname === '/party') {
    let map = 'scrapyard';
    let durationS: number | undefined;
    try {
      const body = JSON.parse((await readBody(req)) || '{}') as { map?: string; durationS?: number };
      if (typeof body.map === 'string') map = body.map.toLowerCase();
      if (typeof body.durationS === 'number' && Number.isFinite(body.durationS)) {
        durationS = Math.round(
          Math.min(PARTY_DURATION_MAX_S, Math.max(PARTY_DURATION_MIN_S, body.durationS)),
        );
      }
    } catch {
      json(res, 400, { error: 'invalid JSON body' });
      return;
    }
    if (!MAP_IDS.includes(map)) {
      json(res, 400, { error: `unknown map '${map}'` });
      return;
    }
    const code = makePartyCode();
    // joinAnytime: friends arriving after the match kicked off drop straight in
    // instead of spectating — that's the point of sharing a code.
    rooms.set(code, {
      room: new GameRoom({ map, joinAnytime: true, durationS }),
      isParty: true,
      emptySince: Date.now(),
      durationS,
    });
    console.log(`[party] created ${code} on ${map}${durationS ? ` · ${durationS}s` : ''}`);
    json(res, 201, { code, mapId: map, durationS: durationS ?? null });
    return;
  }

  // Look up a party before joining: 200 {code, mapId, players, durationS} or 404.
  const partyGet = req.method === 'GET' && url.pathname.match(/^\/party\/([A-Za-z0-9]+)$/);
  if (partyGet) {
    const code = partyGet[1].toUpperCase();
    const entry = rooms.get(code);
    if (!entry || !entry.isParty) {
      json(res, 404, { error: 'unknown party code' });
      return;
    }
    json(res, 200, {
      code,
      mapId: entry.room.arenaId,
      players: entry.room.playerCount,
      durationS: entry.durationS ?? null,
    });
    return;
  }

  json(res, 404, { error: 'not found' });
}

async function main(): Promise<void> {
  await RAPIER.init(); // WASM must be ready before any world/body is created.

  rooms.set(PUBLIC_CODE, { room: new GameRoom(), isParty: false, emptySince: 0 });
  const publicRoom = rooms.get(PUBLIC_CODE)!.room;

  const httpServer = createServer((req, res) => void handleHttp(req, res));
  const wss = new WebSocketServer({ server: httpServer });

  // TEMPORARY dev aid (NITRO_DEMO_BOT=1): a practice-dummy kart that slowly
  // circles the arena so weapons/FX can be tested solo. It's a full player —
  // auto-aim locks it, missiles home on it, it takes damage, dies, and
  // respawns. Public room only — parties are just you and your friends.
  if (process.env.NITRO_DEMO_BOT === '1') startDemoBot(publicRoom);

  wss.on('connection', (socket: WebSocket, req: IncomingMessage) => {
    // `?room=CODE` routes into a party; no param = the public room.
    let code = PUBLIC_CODE;
    try {
      const url = new URL(req.url ?? '', 'http://localhost');
      code = url.searchParams.get('room')?.toUpperCase() ?? PUBLIC_CODE;
    } catch {
      /* fall through to public */
    }
    const entry = rooms.get(code);
    if (!entry) {
      socket.close(4404, 'unknown party code');
      return;
    }
    const room = entry.room;

    socket.binaryType = 'arraybuffer';
    room.addPlayer(socket, parseIdentity(req));

    socket.on('message', (data: RawData, isBinary: boolean) => {
      if (!isBinary) return; // protocol is binary-only
      const buf = toArrayBuffer(data);
      if (buf) room.handleMessage(socket, buf);
    });

    socket.on('close', () => room.removePlayer(socket));
    socket.on('error', () => room.removePlayer(socket));
  });

  // Fixed authoritative tick via a real-time accumulator: advance by the elapsed
  // wall-clock in whole SIM_DT ticks, so the server holds a true TICK_RATE even
  // when the timer fires late. This keeps it aligned with the client's own
  // fixed-step accumulator (tight prediction convergence). We fire the timer
  // faster than the tick to keep phase error small; catch-up is capped so a
  // stalled process can't spiral. Every room advances by the same whole ticks.
  let last = performance.now();
  let acc = 0;
  setInterval(() => {
    const now = performance.now();
    acc += now - last;
    last = now;
    let n = 0;
    while (acc >= TICK_INTERVAL && n < 5) {
      for (const { room } of rooms.values()) room.tick();
      acc -= TICK_INTERVAL;
      n++;
    }
    if (n === 5) acc = 0; // fell too far behind — drop the backlog
  }, TICK_INTERVAL / 2);

  // Party lifecycle: tear down rooms that stayed empty past the TTL.
  setInterval(() => {
    const now = Date.now();
    for (const [code, entry] of rooms) {
      if (!entry.isParty) continue;
      if (entry.room.playerCount > 0) {
        entry.emptySince = 0;
      } else {
        if (entry.emptySince === 0) entry.emptySince = now;
        if (now - entry.emptySince > PARTY_EMPTY_TTL_MS) {
          entry.room.dispose();
          rooms.delete(code);
          console.log(`[party] closed ${code} (empty)`);
        }
      }
    }
  }, 10_000);

  // Lightweight bandwidth report (per-room, per-client, at the snapshot rate).
  setInterval(() => {
    for (const [code, { room }] of rooms) {
      if (room.playerCount === 0) continue;
      const bytesPerSec = room.lastSnapshotSize * SNAPSHOT_RATE;
      console.log(
        `[stats] room=${code} players=${room.playerCount} snapshot=${room.lastSnapshotSize}B ` +
          `~${(bytesPerSec / 1024).toFixed(1)}KB/s per client · ${room.inputFeedStats()}`,
      );
    }
  }, 2000);

  httpServer.listen(PORT, () => {
    console.log(`Nitro Clash game-server on :${PORT} — tick ${TICK_RATE}Hz, snapshots ${SNAPSHOT_RATE}Hz`);
  });
}

/** Join a synthetic practice-dummy player and feed it slow-circle inputs each
 *  tick. Its "socket" is a stub — snapshots sent to it vanish harmlessly. */
function startDemoBot(room: GameRoom): void {
  const sock = {
    readyState: 1, // ws.OPEN — so broadcast() keeps writing to it
    send() {},
    close() {},
    on() {},
  } as unknown as WebSocket;
  room.addPlayer(sock, { displayName: 'Demo Bot', isBot: true });

  let seq = 0;
  setInterval(() => {
    room.handleMessage(
      sock,
      encodeInput({
        seq: ++seq,
        timestamp: Date.now(),
        throttle: 0.4,
        steering: 0.35, // gentle constant right turn = slow circles
        brake: false,
        fire: false,
        aimAngle: 0,
      }),
    );
  }, TICK_INTERVAL);
  console.log('[demo] practice bot joined (NITRO_DEMO_BOT=1) — shoot at will');
}

/** Normalize a ws RawData payload into a tight ArrayBuffer for the codec.
 *  `new Uint8Array(buf)` copies into a fresh, exactly-sized ArrayBuffer (never a
 *  SharedArrayBuffer, and free of any pooled byteOffset). */
function toArrayBuffer(data: RawData): ArrayBuffer | null {
  if (data instanceof ArrayBuffer) return data;
  if (Buffer.isBuffer(data)) return new Uint8Array(data).buffer;
  if (Array.isArray(data)) return new Uint8Array(Buffer.concat(data)).buffer;
  return null;
}

main().catch((err) => {
  console.error('Fatal: game-server failed to start', err);
  process.exit(1);
});
