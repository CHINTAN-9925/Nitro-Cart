import type { MatchCompleteRequest, PlayerMatchResult } from '@nitro-clash/shared';

// Server-to-server reporting of finished matches to the API. Fire-and-forget and
// fully guarded: a missing config or a down API must never break the match loop.
// The API decides all XP/currency/unlocks — the game-server only reports facts.

const API_URL = process.env.API_URL ?? '';
const SECRET = process.env.MATCH_REPORT_SECRET ?? '';

export function matchReportingEnabled(): boolean {
  return API_URL !== '' && SECRET !== '';
}

export async function reportMatch(req: MatchCompleteRequest): Promise<void> {
  if (!matchReportingEnabled()) return;
  if (req.results.length === 0) return;
  try {
    const res = await fetch(`${API_URL}/matches/complete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-match-secret': SECRET },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      console.error(`[report] match ${req.matchId} rejected: HTTP ${res.status}`);
    }
  } catch (err) {
    console.error('[report] failed to reach API:', (err as Error).message);
  }
}

/** Build a report body from ranked results + the netId→account mapping. Only
 *  players with a backend account are included (anonymous ones are skipped). */
export function buildReport(
  matchId: string,
  mode: string,
  mapId: string,
  duration: number,
  ranked: { netId: number; score: number; kills: number; deaths: number }[],
  accountOf: (netId: number) => string | undefined,
): MatchCompleteRequest {
  const results: PlayerMatchResult[] = [];
  ranked.forEach((r, i) => {
    const playerId = accountOf(r.netId);
    if (!playerId) return;
    results.push({
      playerId,
      kills: r.kills,
      deaths: r.deaths,
      score: r.score,
      placement: i + 1, // ranked[] is pre-sorted best-first
    });
  });
  return { matchId, mode, mapId, duration, results };
}
