import { STYLE } from '@nitro-clash/shared';
import { gameStore } from '../state/gameStore';

const NOVA_COLOR = '#7df9ff';

/**
 * Style-meter bar above the weapon slot: fills with damage/kills/airtime and
 * pulses "NOVA READY — Q" when full. Reads `style`/`novaReady` from the store
 * (fed by the Engine from each snapshot).
 */
export function createStyleMeter(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;bottom:120px;right:16px;width:96px;' +
    'display:flex;flex-direction:column;align-items:center;gap:4px;';

  const label = document.createElement('div');
  label.style.cssText =
    'font-size:10px;font-weight:800;letter-spacing:0.08em;opacity:0.75;' +
    'text-transform:uppercase;transition:color 0.2s;';
  label.textContent = 'style';

  const track = document.createElement('div');
  track.style.cssText =
    'width:100%;height:8px;border-radius:4px;background:rgba(0,0,0,0.45);' +
    'border:1px solid rgba(255,255,255,0.12);overflow:hidden;';
  const fill = document.createElement('div');
  fill.style.cssText =
    `height:100%;width:0%;border-radius:4px;background:${NOVA_COLOR};` +
    'transition:width 0.2s ease-out,box-shadow 0.2s;';
  track.append(fill);
  el.append(label, track);

  if (!document.getElementById('nova-keyframes')) {
    const style = document.createElement('style');
    style.id = 'nova-keyframes';
    style.textContent =
      '@keyframes novapulse{0%,100%{box-shadow:0 0 4px ' + NOVA_COLOR + '66}50%{box-shadow:0 0 14px ' + NOVA_COLOR + '}}';
    document.head.append(style);
  }

  const render = (s = gameStore.getState()) => {
    fill.style.width = `${Math.min(100, (s.style / STYLE.max) * 100)}%`;
    if (s.novaReady) {
      label.textContent = 'nova ready — q';
      label.style.color = NOVA_COLOR;
      label.style.opacity = '1';
      fill.style.animation = 'novapulse 0.7s infinite';
    } else {
      label.textContent = 'style';
      label.style.color = '';
      label.style.opacity = '0.75';
      fill.style.animation = '';
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}
