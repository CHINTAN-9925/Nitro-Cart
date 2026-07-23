import { gameStore } from '../state/gameStore';
import type { ObjectiveState } from '@nitro-clash/shared';

/**
 * Top-center objective readout (Phase 5), just below the match timer. Renders the
 * mode's live objective from the store: team scores (TDM/CTF), hill control
 * (KotH), or the shrinking safe radius (BR). FFA has none, so it hides.
 */
export function createObjectiveBanner(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:54px;left:50%;transform:translateX(-50%);' +
    'padding:4px 14px;background:rgba(0,0,0,0.4);border-radius:8px;' +
    'backdrop-filter:blur(4px);font-size:15px;font-weight:600;' +
    'font-variant-numeric:tabular-nums;white-space:nowrap;display:none;';

  const render = (s = gameStore.getState()) => {
    const text = describe(s.objective);
    if (!text) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.innerHTML = text;
  };
  render();
  gameStore.subscribe(render);
  return el;
}

function describe(o: ObjectiveState | null): string | null {
  if (!o) return null;
  switch (o.mode) {
    case 'tdm':
    case 'ctf': {
      const [red, blue] = o.teamScores ?? [0, 0];
      const label = o.mode === 'ctf' ? 'CTF' : 'TDM';
      return `<span style="color:#ff6b6b">${red}</span> &nbsp;${label}&nbsp; <span style="color:#5b9bff">${blue}</span>`;
    }
    case 'koth': {
      const ctrl = o.hill?.controller;
      const who = ctrl === undefined || ctrl === 255 ? 'Contested' : `P${ctrl} holds`;
      return `HILL — ${who}`;
    }
    case 'br':
      return `SAFE ZONE — ${Math.round(o.safeRadius ?? 0)}m`;
    case 'bomb': {
      const b = o.bomb;
      if (!b || b.carrierNetId === 255) return '💣 ARMING…';
      const s = Math.ceil(b.fuseRemainingMs / 1000);
      const urgent = b.fuseRemainingMs <= 5000;
      return `💣 P${b.carrierNetId} — <span style="color:${urgent ? '#ff4433' : '#ffd24a'}">${s}s</span>`;
    }
    default:
      return null;
  }
}
