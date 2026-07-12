import { Engine, type EngineDebugState } from './core/Engine';
import { mountHUD } from './ui/HUD';
import { MainMenu, type EnterMatchOptions } from './ui/menu/Menu';
import { api } from './net/ApiClient';
import { partyWsUrl } from './net/PartyClient';

interface NitroDebug {
  ready: boolean;
  getState: () => EngineDebugState;
  reset: (x: number, z: number, yaw: number) => void;
}

declare global {
  interface Window {
    __NITRO__?: NitroDebug;
    /** Menu/API debug hook for the Phase 4 headless eval harness. */
    __NITRO_MENU__?: {
      api: typeof api;
      enterMatch: (opts: EnterMatchOptions) => void;
    };
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud') as HTMLElement;

  let engine: Engine | null = null;

  // Launch the game once matchmaking (or the harness) hands us a server + identity.
  const enterMatch = async (opts: EnterMatchOptions): Promise<void> => {
    if (engine) return; // already in a match
    canvas.style.display = 'block';
    if (opts.partyCode) showPartyChip(opts.partyCode);
    engine = await Engine.create(canvas, { wsUrl: opts.wsUrl, identity: opts.identity, map: opts.map });
    mountHUD(hudRoot, { localNetId: () => engine!.myNetId });
    engine.start();
    window.__NITRO__ = {
      ready: true,
      getState: () => engine!.getDebugState(),
      reset: (x, z, yaw) => engine!.resetKart(x, z, yaw),
    };
  };

  window.__NITRO_MENU__ = { api, enterMatch: (opts) => void enterMatch(opts) };

  // Autoplay fast-path: `?autoplay` (optionally `&ws=ws://…&map=<id>&party=<code>`)
  // boots straight into a match, bypassing the menu. Used by the browser eval
  // harnesses and for deep-linking; with no reachable server it falls back to
  // offline driving. Online, the server announces its map in the join handshake.
  const params = new URLSearchParams(location.search);
  if (params.has('autoplay')) {
    const base = params.get('ws') ?? (import.meta.env.VITE_WS_URL ?? 'ws://localhost:3001');
    const map = params.get('map') ?? undefined;
    const party = params.get('party')?.toUpperCase();
    await enterMatch({ wsUrl: party ? partyWsUrl(party, base) : base, map, partyCode: party });
    return;
  }

  const menu = new MainMenu((opts) => void enterMatch(opts));
  menu.mount(document.body);
  canvas.style.display = 'none'; // hidden until a match starts
}

/** Small persistent chip so the host can re-read / copy the party code while
 *  in-game (the menu that showed it is hidden once the match starts). */
function showPartyChip(code: string): void {
  const chip = document.createElement('div');
  chip.textContent = `PARTY ${code}`;
  chip.title = 'Click to copy the party code';
  chip.style.cssText = [
    'position:fixed', 'top:10px', 'right:10px', 'z-index:50',
    'padding:6px 12px', 'border-radius:8px', 'cursor:pointer', 'pointer-events:auto',
    'font:800 12px/1.2 system-ui,sans-serif', 'letter-spacing:2px',
    'color:#9fe8d8', 'background:rgba(10,25,22,0.72)', 'border:1px solid rgba(63,240,200,0.35)',
  ].join(';');
  chip.onclick = () => {
    void navigator.clipboard?.writeText(code).catch(() => {});
    chip.textContent = 'COPIED!';
    setTimeout(() => (chip.textContent = `PARTY ${code}`), 1200);
  };
  document.body.append(chip);
}

bootstrap().catch((err) => {
  console.error('Failed to start Nitro Clash:', err);
});
