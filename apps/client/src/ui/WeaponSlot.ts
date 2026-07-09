import { gameStore } from '../state/gameStore';

/** Bottom-right current-weapon slot with ammo count. */
export function createWeaponSlot(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;bottom:16px;right:16px;width:96px;height:96px;' +
    'background:rgba(0,0,0,0.4);border-radius:14px;backdrop-filter:blur(4px);' +
    'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
    'border:1px solid rgba(255,255,255,0.1);';

  const icon = document.createElement('div');
  icon.style.cssText = 'font-size:14px;font-weight:700;text-transform:uppercase;text-align:center;opacity:0.9;';
  const ammo = document.createElement('div');
  ammo.style.cssText = 'font-size:12px;opacity:0.6;margin-top:6px;';
  el.append(icon, ammo);

  const render = (s = gameStore.getState()) => {
    if (s.weapon) {
      icon.textContent = s.weapon.replace('_', ' ');
      ammo.textContent = `x${s.ammo}`;
    } else {
      icon.textContent = '—';
      ammo.textContent = 'no weapon';
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}
