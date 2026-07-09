import { Engine, type EngineDebugState } from './core/Engine';
import { mountHUD } from './ui/HUD';

interface NitroDebug {
  ready: boolean;
  getState: () => EngineDebugState;
  reset: (x: number, z: number, yaw: number) => void;
}

declare global {
  interface Window {
    __NITRO__?: NitroDebug;
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud') as HTMLElement;

  mountHUD(hudRoot);

  const engine = await Engine.create(canvas);
  engine.start();

  // Debug hook for the headless evaluation harness (harmless in production).
  window.__NITRO__ = {
    ready: true,
    getState: () => engine.getDebugState(),
    reset: (x, z, yaw) => engine.resetKart(x, z, yaw),
  };
}

bootstrap().catch((err) => {
  console.error('Failed to start Nitro Clash:', err);
});
