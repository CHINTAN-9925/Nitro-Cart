import { gameStore } from '../state/gameStore';

/**
 * Tab-to-show scoreboard: all players ranked by score with K/D columns. Held
 * open while Tab is down. Reads the roster the Engine writes from snapshots.
 */
export function createScoreboard(): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);' +
    'min-width:340px;padding:18px 22px;background:rgba(12,14,20,0.86);' +
    'border-radius:14px;border:1px solid rgba(255,255,255,0.12);' +
    'backdrop-filter:blur(6px);display:none;';

  const title = document.createElement('div');
  title.textContent = 'SCOREBOARD';
  title.style.cssText = 'font-size:12px;letter-spacing:3px;opacity:0.6;margin-bottom:12px;text-align:center;';

  const table = document.createElement('div');
  el.append(title, table);

  let visible = false;
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Tab') {
      e.preventDefault();
      visible = true;
      el.style.display = 'block';
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Tab') {
      visible = false;
      el.style.display = 'none';
    }
  });

  const render = (s = gameStore.getState()) => {
    if (!visible) return;
    const rows = [...s.scoreboard].sort((a, b) => b.score - a.score || b.kills - a.kills);
    table.innerHTML =
      '<div style="display:grid;grid-template-columns:1fr 48px 48px 56px;gap:6px;' +
      'font-size:10px;letter-spacing:1px;opacity:0.5;padding-bottom:6px;">' +
      '<span>PLAYER</span><span style="text-align:right">K</span>' +
      '<span style="text-align:right">D</span><span style="text-align:right">SCORE</span></div>';
    for (const r of rows) {
      const row = document.createElement('div');
      row.style.cssText =
        'display:grid;grid-template-columns:1fr 48px 48px 56px;gap:6px;font-size:14px;' +
        'padding:5px 0;font-variant-numeric:tabular-nums;' +
        (r.isLocal ? 'color:#ffcc44;font-weight:700;' : 'color:#eee;');
      row.innerHTML =
        `<span>${r.name}${r.isLocal ? ' (you)' : ''}</span>` +
        `<span style="text-align:right">${r.kills}</span>` +
        `<span style="text-align:right">${r.deaths}</span>` +
        `<span style="text-align:right">${r.score}</span>`;
      table.append(row);
    }
  };
  gameStore.subscribe(render);
  return el;
}
