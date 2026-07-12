-- Phase 5: ranked (Glicko-2) + battle pass. Idempotent (IF NOT EXISTS / ADD COLUMN IF NOT EXISTS).

-- Glicko-2 rating state lives alongside the legacy rank_points (which now doubles
-- as the player's Glicko rating `r`). rd/volatility complete the Glicko-2 triple.
ALTER TABLE players ADD COLUMN IF NOT EXISTS rd               REAL    NOT NULL DEFAULT 350;
ALTER TABLE players ADD COLUMN IF NOT EXISTS volatility       REAL    NOT NULL DEFAULT 0.06;
ALTER TABLE players ADD COLUMN IF NOT EXISTS ranked_matches   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN IF NOT EXISTS ranked_ban_until TIMESTAMPTZ;

-- Flag ranked match rows so history/analytics can tell casual from competitive.
ALTER TABLE match_results ADD COLUMN IF NOT EXISTS ranked BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS seasons (
  season_number INT PRIMARY KEY,
  name          VARCHAR(64) NOT NULL,
  start_date    TIMESTAMPTZ NOT NULL,
  end_date      TIMESTAMPTZ NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT true
);

-- One row per player per season: cumulative season XP, derived tier, premium ownership.
CREATE TABLE IF NOT EXISTS battle_pass_progress (
  player_id  UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  season     INT NOT NULL,
  xp         INTEGER NOT NULL DEFAULT 0,
  tier       INTEGER NOT NULL DEFAULT 1,
  is_premium BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (player_id, season)
);
