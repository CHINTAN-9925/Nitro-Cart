// Ranked rating — a faithful Glicko-2 implementation plus the rank-tier ladder.
// Pure and provider-independent: the API server is authority (it alone writes a
// player's rating), but both runtimes read the same math so a client can preview
// a rating change without the server ever trusting the client's number.
//
// Reference: Glickman, "Example of the Glicko-2 system" (2013). We reproduce his
// worked example exactly as a test vector (see EV-5.2a).

/** Glicko-2 system constant τ: constrains volatility change. 0.5 is typical. */
export const GLICKO_TAU = 0.5;
/** Rating scale factor between Glicko (r/RD) and Glicko-2 (μ/φ) space. */
const SCALE = 173.7178;
const DEFAULT_RATING = 1500;

export interface Glicko {
  rating: number; // r
  rd: number; // RD (rating deviation)
  volatility: number; // σ
}

/** A player's default (unrated) rating: wide deviation so placement moves fast. */
export function defaultGlicko(): Glicko {
  return { rating: DEFAULT_RATING, rd: 350, volatility: 0.06 };
}

/** One opponent faced this rating period, with the score against them. */
export interface GlickoGame {
  opponent: Glicko;
  /** 1 = win, 0.5 = draw, 0 = loss. */
  score: number;
}

function g(phi: number): number {
  return 1 / Math.sqrt(1 + (3 * phi * phi) / (Math.PI * Math.PI));
}

function expectedScore(mu: number, muJ: number, phiJ: number): number {
  return 1 / (1 + Math.exp(-g(phiJ) * (mu - muJ)));
}

/**
 * Update one player's Glicko from the games they played this period. Returns a
 * fresh Glicko (never mutates the input). With no games, RD decays toward the
 * max (uncertainty grows) per the standard "no result" step.
 */
export function glicko2Update(player: Glicko, games: GlickoGame[], tau = GLICKO_TAU): Glicko {
  const mu = (player.rating - DEFAULT_RATING) / SCALE;
  const phi = player.rd / SCALE;
  const sigma = player.volatility;

  if (games.length === 0) {
    // No games: only the deviation grows (step 6 with v→∞).
    const phiStar = Math.sqrt(phi * phi + sigma * sigma);
    return { rating: player.rating, rd: Math.min(phiStar * SCALE, 350), volatility: sigma };
  }

  // Step 3: estimated variance v.
  let vInv = 0;
  // Step 4 accumulator: Δ direction.
  let deltaSum = 0;
  for (const game of games) {
    const muJ = (game.opponent.rating - DEFAULT_RATING) / SCALE;
    const phiJ = game.opponent.rd / SCALE;
    const gj = g(phiJ);
    const e = expectedScore(mu, muJ, phiJ);
    vInv += gj * gj * e * (1 - e);
    deltaSum += gj * (game.score - e);
  }
  const v = 1 / vInv;
  const delta = v * deltaSum;

  // Step 5: new volatility σ' via the Illinois (regula falsi) algorithm.
  const a = Math.log(sigma * sigma);
  const f = (x: number): number => {
    const ex = Math.exp(x);
    const num = ex * (delta * delta - phi * phi - v - ex);
    const den = 2 * (phi * phi + v + ex) * (phi * phi + v + ex);
    return num / den - (x - a) / (tau * tau);
  };
  let A = a;
  let B: number;
  if (delta * delta > phi * phi + v) {
    B = Math.log(delta * delta - phi * phi - v);
  } else {
    let k = 1;
    while (f(a - k * tau) < 0) k += 1;
    B = a - k * tau;
  }
  let fA = f(A);
  let fB = f(B);
  let guard = 0;
  while (Math.abs(B - A) > 1e-6 && guard < 1000) {
    const C = A + ((A - B) * fA) / (fB - fA);
    const fC = f(C);
    if (fC * fB <= 0) {
      A = B;
      fA = fB;
    } else {
      fA = fA / 2;
    }
    B = C;
    fB = fC;
    guard += 1;
  }
  const sigmaPrime = Math.exp(A / 2);

  // Step 6: pre-rating-period deviation.
  const phiStar = Math.sqrt(phi * phi + sigmaPrime * sigmaPrime);
  // Step 7: new φ' and μ'.
  const phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
  const muPrime = mu + phiPrime * phiPrime * deltaSum;

  return {
    rating: SCALE * muPrime + DEFAULT_RATING,
    rd: SCALE * phiPrime,
    volatility: sigmaPrime,
  };
}

/**
 * Update an entire free-for-all field in one rating period. Each participant
 * plays a pairwise game against every other: win if they finished ahead (lower
 * `placement` number is better), loss if behind, draw if tied. Returns the new
 * Glicko for each entry, index-aligned with the input.
 */
export function updateFfaField(field: { glicko: Glicko; placement: number }[]): Glicko[] {
  return field.map((me) => {
    const games: GlickoGame[] = [];
    for (const other of field) {
      if (other === me) continue;
      const score = me.placement < other.placement ? 1 : me.placement > other.placement ? 0 : 0.5;
      games.push({ opponent: other.glicko, score });
    }
    return glicko2Update(me.glicko, games);
  });
}

// ---- Rank tiers (playbook Feature 5.2) ----

export interface RankTier {
  name: string;
  min: number; // inclusive lower rating bound
}

/** Ordered low→high. The last tier is unbounded above. */
export const RANK_TIERS: RankTier[] = [
  { name: 'Bronze', min: 0 },
  { name: 'Silver', min: 1200 },
  { name: 'Gold', min: 1500 },
  { name: 'Platinum', min: 1800 },
  { name: 'Diamond', min: 2100 },
  { name: 'Champion', min: 2400 },
];

/** The tier a rating falls into. */
export function tierForRating(rating: number): RankTier {
  let tier = RANK_TIERS[0];
  for (const t of RANK_TIERS) if (rating >= t.min) tier = t;
  return tier;
}

/** Ranked matches with wide-RD placement behaviour before rating settles. */
export const PLACEMENT_MATCHES = 10;

/** Ranked leave penalty: rank-point loss + queue ban duration (ms). */
export const LEAVE_PENALTY = { rankPoints: 50, banMs: 5 * 60 * 1000 };
