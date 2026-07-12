import type { WeaponType } from '@nitro-clash/shared';
import { WEAPON_COLORS } from '../ecs/weaponVisuals';
import { gameStore } from '../state/gameStore';

function cssColor(w: WeaponType): string {
  return `#${WEAPON_COLORS[w].toString(16).padStart(6, '0')}`;
}

/**
 * Top-right scrolling list of recent kills, rendered as
 * `killer  [WEAPON]  victim` — the chip carries the killing-blow weapon in its
 * signature color (same hue as the crate icon and HUD slot). Environmental
 * deaths show a neutral ✕ chip.
 */
export function createKillFeed(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:16px;right:16px;display:flex;flex-direction:column;' +
    'gap:4px;align-items:flex-end;max-width:320px;';

  const render = (s = gameStore.getState()) => {
    el.innerHTML = '';
    for (const k of s.kills) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:flex;align-items:center;gap:6px;font-size:12px;padding:4px 10px;' +
        `border-radius:6px;background:rgba(0,0,0,0.45);color:${k.own ? '#ffcc44' : '#fff'};`;

      const killer = document.createElement('span');
      killer.textContent = k.killer;

      const chip = document.createElement('span');
      if (k.weapon) {
        const color = cssColor(k.weapon);
        chip.textContent = k.weapon.replace('_', ' ');
        chip.style.cssText =
          'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;' +
          `padding:1px 6px;border-radius:4px;color:${color};background:${color}22;` +
          `border:1px solid ${color}55;`;
      } else {
        chip.textContent = '✕';
        chip.style.cssText =
          'font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;' +
          'color:#aab;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.15);';
      }

      const victim = document.createElement('span');
      victim.textContent = k.victim;

      row.append(killer, chip, victim);
      el.append(row);
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}
