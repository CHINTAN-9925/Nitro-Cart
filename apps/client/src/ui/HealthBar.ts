import { gameStore } from '../state/gameStore';

/** Top-left health bar with green->red gradient by remaining health. */
export function createHealthBar(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:16px;left:16px;width:220px;padding:8px 10px;' +
    'background:rgba(0,0,0,0.4);border-radius:10px;backdrop-filter:blur(4px);';

  const label = document.createElement('div');
  label.textContent = 'HEALTH';
  label.style.cssText = 'font-size:10px;letter-spacing:2px;opacity:0.6;margin-bottom:5px;';

  const track = document.createElement('div');
  track.style.cssText = 'height:12px;border-radius:6px;background:rgba(255,255,255,0.12);overflow:hidden;';
  const fill = document.createElement('div');
  fill.style.cssText = 'height:100%;width:100%;border-radius:6px;transition:width 0.15s ease;';
  track.append(fill);
  el.append(label, track);

  const render = (s = gameStore.getState()) => {
    const pct = Math.max(0, Math.min(100, s.health));
    fill.style.width = `${pct}%`;
    // Hue 120 (green) -> 0 (red).
    const hue = (pct / 100) * 120;
    fill.style.background = `hsl(${hue}, 80%, 45%)`;
  };
  render();
  gameStore.subscribe(render);
  return el;
}
