import { gameStore } from '../state/gameStore';

/** Bottom-center speed readout + FPS. */
export function createSpeedMeter(): HTMLElement {
  const el = document.createElement('div');
  el.className = 'hud-speed';
  el.style.cssText =
    'position:absolute;bottom:16px;left:50%;transform:translateX(-50%);' +
    'padding:8px 18px;background:rgba(0,0,0,0.4);border-radius:10px;' +
    'backdrop-filter:blur(4px);font-variant-numeric:tabular-nums;text-align:center;';

  const speedEl = document.createElement('div');
  speedEl.style.cssText = 'font-size:28px;font-weight:700;line-height:1;';
  const unitEl = document.createElement('div');
  unitEl.textContent = 'km/h';
  unitEl.style.cssText = 'font-size:11px;opacity:0.6;letter-spacing:2px;';
  const fpsEl = document.createElement('div');
  fpsEl.style.cssText = 'font-size:10px;opacity:0.5;margin-top:4px;';

  el.append(speedEl, unitEl, fpsEl);

  const render = (s = gameStore.getState()) => {
    // Present internal units/sec as a punchier "km/h"-style number.
    speedEl.textContent = String(Math.round(s.speed * 12));
    fpsEl.textContent = `${Math.round(s.fps)} FPS`;
  };
  render();
  gameStore.subscribe(render);
  return el;
}
