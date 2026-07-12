-- Phase 4 initial schema. Idempotent (IF NOT EXISTS) so re-running is safe.

CREATE TABLE IF NOT EXISTS players (
  id             UUID PRIMARY KEY,
  auth_provider  VARCHAR(16) NOT NULL,
  email          VARCHAR(255) UNIQUE,
  password_hash  VARCHAR(255),
  google_sub     VARCHAR(255) UNIQUE,
  display_name   VARCHAR(32) NOT NULL,
  xp             INTEGER NOT NULL DEFAULT 0,
  level          INTEGER NOT NULL DEFAULT 1,
  currency_soft  INTEGER NOT NULL DEFAULT 0,
  currency_premium INTEGER NOT NULL DEFAULT 0,
  rank_points    INTEGER NOT NULL DEFAULT 1500,
  region         VARCHAR(8) NOT NULL DEFAULT 'na',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS item_catalog (
  id             VARCHAR(64) PRIMARY KEY,
  category       VARCHAR(16) NOT NULL,
  name           VARCHAR(64) NOT NULL,
  rarity         VARCHAR(16) NOT NULL,
  is_default     BOOLEAN NOT NULL DEFAULT false,
  unlock_level   INTEGER,
  price_soft     INTEGER,
  price_premium  INTEGER,
  season         INTEGER
);

CREATE TABLE IF NOT EXISTS player_items (
  player_id      UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  item_id        VARCHAR(64) NOT NULL REFERENCES item_catalog(id),
  acquired_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (player_id, item_id)
);

CREATE TABLE IF NOT EXISTS player_loadout (
  player_id      UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  slot           VARCHAR(16) NOT NULL,
  item_id        VARCHAR(64) NOT NULL REFERENCES item_catalog(id),
  PRIMARY KEY (player_id, slot)
);

CREATE TABLE IF NOT EXISTS match_results (
  id             BIGSERIAL PRIMARY KEY,
  match_id       VARCHAR(64) NOT NULL,
  player_id      UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  mode           VARCHAR(16) NOT NULL,
  map_id         VARCHAR(32) NOT NULL,
  kills          INTEGER NOT NULL DEFAULT 0,
  deaths         INTEGER NOT NULL DEFAULT 0,
  score          INTEGER NOT NULL DEFAULT 0,
  placement      INTEGER NOT NULL DEFAULT 0,
  xp_earned      INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- One row per (match, player): the unique index makes match reporting idempotent.
  UNIQUE (match_id, player_id)
);
CREATE INDEX IF NOT EXISTS idx_match_results_player ON match_results (player_id, created_at DESC);

CREATE TABLE IF NOT EXISTS daily_challenges (
  player_id       UUID NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  challenge_id    VARCHAR(32) NOT NULL,
  assigned_date   DATE NOT NULL,
  progress        INTEGER NOT NULL DEFAULT 0,
  target          INTEGER NOT NULL,
  reward_xp       INTEGER NOT NULL,
  reward_currency INTEGER NOT NULL,
  completed       BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (player_id, challenge_id, assigned_date)
);
