import { defineConfig } from 'vite';

/** Strip a proxy prefix, keeping the query (`/gs?room=ABCDE` -> `/?room=ABCDE`). */
const strip =
  (prefix: string) =>
  (path: string): string => {
    const rest = path.slice(prefix.length);
    return rest.startsWith('/') ? rest : `/${rest}`;
  };

export default defineConfig({
  server: {
    port: 5173,
    // Listen on all interfaces so an ngrok tunnel / LAN device can reach the dev
    // server, and accept the tunnel's Host header (Vite blocks unknown hosts).
    host: true,
    allowedHosts: ['.ngrok-free.app', '.ngrok.app', '.ngrok.io'],
    // A visitor on the tunnel can only reach this one origin, so the game-server
    // (:3001 — WebSocket + party API) and the api-server (:3000 — REST) are
    // proxied through it. The client picks these paths automatically whenever the
    // page is not served from localhost — see src/net/endpoints.ts.
    proxy: {
      '/gs': {
        target: 'http://localhost:3001',
        ws: true,
        changeOrigin: true,
        rewrite: strip('/gs'),
      },
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
        rewrite: strip('/api'),
      },
    },
  },
  // Rapier ships a WASM module; make sure it is not pre-bundled incorrectly.
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
  build: {
    target: 'es2022',
  },
});
