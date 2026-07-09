import { gameStore } from '../state/gameStore';

/** Top-right scrolling list of recent kills (data arrives in Phase 3). */
export function createKillFeed(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:16px;right:16px;display:flex;flex-direction:column;' +
    'gap:4px;align-items:flex-end;max-width:280px;';

  const render = (s = gameStore.getState()) => {
    el.innerHTML = '';
    for (const k of s.kills) {
      const row = document.createElement('div');
      row.textContent = k.text;
      row.style.cssText =
        'font-size:12px;padding:4px 10px;border-radius:6px;' +
        `background:rgba(0,0,0,0.45);color:${k.own ? '#ffcc44' : '#fff'};`;
      el.append(row);
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}
