import type { WeaponType } from '@nitro-clash/shared';
import { WEAPON_COLORS } from '../ecs/weaponVisuals';

/** Stacking container, created lazily on the first toast. */
let container: HTMLDivElement | null = null;

function ensureContainer(): HTMLDivElement {
  if (container) return container;
  container = document.createElement('div');
  container.style.cssText =
    'position:fixed;bottom:140px;left:50%;transform:translateX(-50%);z-index:900;' +
    'display:flex;flex-direction:column-reverse;align-items:center;gap:6px;pointer-events:none;';
  document.body.append(container);
  return container;
}

/**
 * Floating "+ MISSILE" confirmation when the local player grabs a crate, in the
 * weapon's signature color (same hue as the crate icon and HUD slot). Rises,
 * lingers a beat, fades — never blocks aim (pointer-events: none).
 */
export function showPickupToast(weapon: WeaponType): void {
  const color = `#${WEAPON_COLORS[weapon].toString(16).padStart(6, '0')}`;
  const toast = document.createElement('div');
  toast.textContent = `+ ${weapon.replace('_', ' ').toUpperCase()}`;
  toast.style.cssText =
    'font:800 18px/1.2 system-ui,sans-serif;letter-spacing:0.08em;padding:6px 16px;' +
    `color:${color};background:rgba(0,0,0,0.55);border:1px solid ${color}66;` +
    `border-radius:10px;text-shadow:0 0 12px ${color}88;` +
    'opacity:0;transform:translateY(10px);transition:opacity 0.15s ease-out,transform 1.1s ease-out;';
  ensureContainer().append(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(-14px)';
  });
  setTimeout(() => {
    toast.style.transition = 'opacity 0.4s ease-in,transform 0.4s ease-in';
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-30px)';
  }, 900);
  setTimeout(() => toast.remove(), 1400);
}
