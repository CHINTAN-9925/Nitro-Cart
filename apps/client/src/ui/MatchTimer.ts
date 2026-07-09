import { gameStore } from '../state/gameStore';

/** Top-center match countdown (mm:ss). */
export function createMatchTimer(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:16px;left:50%;transform:translateX(-50%);' +
    'padding:6px 16px;background:rgba(0,0,0,0.4);border-radius:10px;' +
    'backdrop-filter:blur(4px);font-size:22px;font-weight:700;' +
    'font-variant-numeric:tabular-nums;letter-spacing:1px;';

  const render = (s = gameStore.getState()) => {
    const t = Math.max(0, Math.floor(s.matchTime));
    const m = Math.floor(t / 60);
    const sec = t % 60;
    el.textContent = `${m}:${String(sec).padStart(2, '0')}`;
  };
  render();
  gameStore.subscribe(render);
  return el;
}
