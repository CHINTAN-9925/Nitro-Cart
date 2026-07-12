import type { WeaponType } from '@nitro-clash/shared';
import { WEAPON_COLORS } from '../ecs/weaponVisuals';
import { gameStore } from '../state/gameStore';

/** CSS hex for a weapon's signature color (shared with crate icons/FX). */
function cssColor(w: WeaponType): string {
  return `#${WEAPON_COLORS[w].toString(16).padStart(6, '0')}`;
}

/** Bottom-right current-weapon slot with ammo count, tinted to match the
 *  weapon's crate-icon color so HUD and world read as one system. */
export function createWeaponSlot(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;bottom:16px;right:16px;width:96px;height:96px;' +
    'background:rgba(0,0,0,0.4);border-radius:14px;backdrop-filter:blur(4px);' +
    'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
    'border:1px solid rgba(255,255,255,0.1);transition:border-color 0.15s,box-shadow 0.15s;';

  const dot = document.createElement('div');
  dot.style.cssText =
    'width:12px;height:12px;border-radius:50%;margin-bottom:7px;' +
    'background:rgba(255,255,255,0.15);transition:background 0.15s,box-shadow 0.15s;';
  const icon = document.createElement('div');
  icon.style.cssText = 'font-size:14px;font-weight:700;text-transform:uppercase;text-align:center;opacity:0.95;';
  const ammo = document.createElement('div');
  ammo.style.cssText = 'font-size:12px;opacity:0.6;margin-top:6px;';
  el.append(dot, icon, ammo);

  const render = (s = gameStore.getState()) => {
    if (s.weapon) {
      const color = cssColor(s.weapon as WeaponType);
      icon.textContent = s.weapon.replace('_', ' ');
      icon.style.color = color;
      ammo.textContent = `x${s.ammo}`;
      dot.style.background = color;
      dot.style.boxShadow = `0 0 8px ${color}`;
      el.style.borderColor = `${color}66`;
      el.style.boxShadow = `0 0 12px ${color}33 inset`;
    } else {
      icon.textContent = '—';
      icon.style.color = '';
      ammo.textContent = 'no weapon';
      dot.style.background = 'rgba(255,255,255,0.15)';
      dot.style.boxShadow = 'none';
      el.style.borderColor = 'rgba(255,255,255,0.1)';
      el.style.boxShadow = 'none';
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}
