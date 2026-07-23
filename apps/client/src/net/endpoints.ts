/**
 * Where the client talks to the backends.
 *
 * Served from localhost (normal dev, the eval harnesses) we hit the game-server
 * and api-server directly on their own ports. Served from anywhere else — an
 * ngrok tunnel handed to playtesters, a LAN IP — those ports are not reachable
 * from the visitor's machine and an https page may not open a plain ws://
 * socket, so everything goes back through the page's own origin and is proxied
 * to the two servers by the dev server (see apps/client/vite.config.ts).
 */

const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', ''];

/** Proxy prefixes; must stay in sync with the `server.proxy` keys in vite.config.ts. */
const GAME_PREFIX = '/gs';
const API_PREFIX = '/api';

const isLocalPage = LOCAL_HOSTS.includes(location.hostname);

function sameOrigin(prefix: string, ws: boolean): string {
  const proto = ws ? (location.protocol === 'https:' ? 'wss:' : 'ws:') : location.protocol;
  return `${proto}//${location.host}${prefix}`;
}

/** WebSocket + party-HTTP base for the game-server. */
export const WS_URL: string =
  (import.meta.env.VITE_WS_URL as string | undefined) ??
  (isLocalPage ? 'ws://localhost:3001' : sameOrigin(GAME_PREFIX, true));

/** REST base for the api-server. */
export const API_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined) ??
  (isLocalPage ? 'http://localhost:3000' : sameOrigin(API_PREFIX, false));

/**
 * Point a server URL the backend handed us at somewhere the *browser* can
 * actually reach. Matchmaking allocates from GAME_SERVER_POOL, which in dev is
 * `ws://localhost:3001` — correct for the host machine, useless for a friend on
 * the tunnel. Rewrite that host to our own base, keeping the query (`?room=`).
 */
export function resolveWsUrl(url: string): string {
  try {
    const u = new URL(url);
    if (!LOCAL_HOSTS.includes(u.hostname)) return url; // a real, routable address
    return `${WS_URL}${u.search}`;
  } catch {
    return url;
  }
}
