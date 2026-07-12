import { MatchPhase } from '@nitro-clash/shared';
import { gameStore, playerName } from '../state/gameStore';

/**
 * Lifecycle overlay covering the non-combat match phases: a waiting-for-players
 * banner, the pre-match countdown, and the end-of-match results podium. Hidden
 * entirely while PLAYING so the HUD is unobstructed. Everything is driven by the
 * server-authoritative MatchState / MatchEnd the Engine writes into the store.
 */
export function createMatchOverlay(localNetId: () => number | null): HTMLElement {
  const el = document.createElement('div');
  el.style.cssText =
    'position:absolute;inset:0;display:none;align-items:center;justify-content:center;' +
    'flex-direction:column;gap:14px;background:rgba(10,12,18,0.72);backdrop-filter:blur(3px);';

  const big = document.createElement('div');
  big.style.cssText = 'font-size:60px;font-weight:800;letter-spacing:2px;';

  const sub = document.createElement('div');
  sub.style.cssText = 'font-size:16px;opacity:0.8;';

  const results = document.createElement('div');
  results.style.cssText = 'display:none;flex-direction:column;gap:6px;min-width:320px;';

  const playAgain = document.createElement('button');
  playAgain.textContent = 'Play Again';
  playAgain.style.cssText =
    'display:none;pointer-events:auto;margin-top:10px;padding:10px 26px;font-size:15px;font-weight:700;' +
    'border:none;border-radius:10px;background:#ffcc44;color:#1a1a1a;cursor:pointer;';
  playAgain.onclick = () => window.location.reload();

  el.append(big, sub, results, playAgain);

  const render = (s = gameStore.getState()) => {
    const phase = s.matchPhase;
    if (phase === MatchPhase.PLAYING) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'flex';
    results.style.display = 'none';
    playAgain.style.display = 'none';
    big.style.display = 'block';

    if (phase === MatchPhase.WAITING) {
      big.textContent = 'NITRO CLASH';
      sub.textContent = `Waiting for players… (${s.scoreboard.length})`;
    } else if (phase === MatchPhase.COUNTDOWN) {
      big.textContent = String(Math.max(1, Math.ceil(s.matchTime)));
      sub.textContent = 'Get ready!';
    } else if (phase === MatchPhase.ENDED) {
      big.style.display = 'none';
      sub.textContent = '';
      renderResults(results, s.results, localNetId());
      results.style.display = 'flex';
      playAgain.style.display = 'block';
    }
  };
  render();
  gameStore.subscribe(render);
  return el;
}

function renderResults(
  container: HTMLElement,
  results: ReturnType<typeof gameStore.getState>['results'],
  localNetId: number | null,
): void {
  container.innerHTML = '';
  const heading = document.createElement('div');
  heading.textContent = 'MATCH RESULTS';
  heading.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:3px;text-align:center;margin-bottom:8px;';
  container.append(heading);

  const rows = results ?? [];
  const medals = ['🥇', '🥈', '🥉'];
  rows.forEach((r, i) => {
    const isLocal = r.netId === localNetId;
    const row = document.createElement('div');
    row.style.cssText =
      'display:grid;grid-template-columns:32px 1fr 60px 60px;gap:8px;padding:8px 12px;' +
      'border-radius:8px;font-size:15px;font-variant-numeric:tabular-nums;' +
      `background:${i === 0 ? 'rgba(255,204,68,0.16)' : 'rgba(255,255,255,0.05)'};` +
      (isLocal ? 'color:#ffcc44;font-weight:700;' : 'color:#eee;');
    row.innerHTML =
      `<span>${medals[i] ?? i + 1}</span>` +
      `<span>${playerName(r.netId)}${isLocal ? ' (you)' : ''}</span>` +
      `<span style="text-align:right">${r.kills}K</span>` +
      `<span style="text-align:right">${r.score} pts</span>`;
    container.append(row);
  });

  const me = rows.find((r) => r.netId === localNetId);
  if (me) {
    const place = rows.indexOf(me) + 1;
    const stats = document.createElement('div');
    stats.style.cssText = 'text-align:center;font-size:13px;opacity:0.75;margin-top:8px;';
    const kd = me.deaths > 0 ? (me.kills / me.deaths).toFixed(2) : String(me.kills);
    stats.textContent = `You placed #${place} · ${me.kills}K / ${me.deaths}D · K/D ${kd} · +${me.score * 10} XP`;
    container.append(stats);
  }
}
