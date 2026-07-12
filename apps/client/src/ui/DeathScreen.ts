import { gameStore } from '../state/gameStore';

/**
 * Full-screen death overlay: desaturating veil + "Eliminated by …" and a
 * respawn hint. Driven purely by the Death/Respawn events the Engine funnels
 * into the store (`death.active`), not inferred from health.
 */
export function createDeathScreen(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;inset:0;display:none;align-items:center;justify-content:center;' +
    'flex-direction:column;gap:10px;background:rgba(20,0,0,0.45);backdrop-filter:grayscale(0.7) blur(1px);';

  const title = document.createElement('div');
  title.textContent = 'ELIMINATED';
  title.style.cssText = 'font-size:44px;font-weight:800;letter-spacing:4px;color:#ff5544;';

  const sub = document.createElement('div');
  sub.style.cssText = 'font-size:16px;opacity:0.85;';

  const hint = document.createElement('div');
  hint.textContent = 'Respawning…';
  hint.style.cssText = 'font-size:13px;opacity:0.6;margin-top:8px;';

  el.append(title, sub, hint);

  const render = (s = gameStore.getState()) => {
    el.style.display = s.death.active ? 'flex' : 'none';
    sub.textContent = s.death.killerName ? `by ${s.death.killerName}` : '';
  };
  render();
  gameStore.subscribe(render);
  return el;
}
