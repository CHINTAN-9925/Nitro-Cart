/**
 * Client for the game-server's party API: create a private room (returns a
 * 5-char join code) or look one up before connecting. The HTTP endpoints live
 * on the game-server itself (same port as the WebSocket), so the base URL is
 * derived from the ws URL.
 */

const WS_BASE: string = import.meta.env.VITE_WS_URL ?? 'ws://localhost:3001';

export interface PartyInfo {
  code: string;
  mapId: string;
  players: number;
  /** Host-chosen match length in seconds (null = mode default). */
  durationS: number | null;
}

function httpBase(wsUrl = WS_BASE): string {
  return wsUrl.replace(/^ws/, 'http').replace(/\/$/, '');
}

/** WebSocket URL that routes into a party room. */
export function partyWsUrl(code: string, wsUrl = WS_BASE): string {
  const sep = wsUrl.includes('?') ? '&' : '?';
  return `${wsUrl}${sep}room=${encodeURIComponent(code)}`;
}

export async function createParty(
  map: string,
  durationS?: number,
): Promise<{ code: string; mapId: string; durationS: number | null }> {
  const res = await fetch(`${httpBase()}/party`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ map, durationS }),
  });
  if (!res.ok) throw new Error(`create party failed (${res.status})`);
  return (await res.json()) as { code: string; mapId: string; durationS: number | null };
}

/** null = no such party (expired or mistyped code). */
export async function fetchParty(code: string): Promise<PartyInfo | null> {
  const res = await fetch(`${httpBase()}/party/${encodeURIComponent(code)}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`party lookup failed (${res.status})`);
  return (await res.json()) as PartyInfo;
}
