import { defineConfig } from 'vite';

export default defineConfig({
  server: { port: 5173 },
  // Rapier ships a WASM module; make sure it is not pre-bundled incorrectly.
  optimizeDeps: {
    exclude: ['@dimforge/rapier3d-compat'],
  },
  build: {
    target: 'es2022',
  },
});
