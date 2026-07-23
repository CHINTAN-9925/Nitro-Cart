import type { GameModeId } from '@nitro-clash/shared';
import type { GameMode } from './GameMode';
import { FfaMode } from './FfaMode';
import { TeamDeathmatchMode } from './TeamDeathmatchMode';
import { CaptureTheFlagMode } from './CaptureTheFlagMode';
import { KingOfTheHillMode } from './KingOfTheHillMode';
import { BattleRoyaleMode } from './BattleRoyaleMode';
import { TimebombMode } from './TimebombMode';

export type { GameMode, ModeContext } from './GameMode';

/** Instantiate the GameMode for an id. */
export function createMode(id: GameModeId): GameMode {
  switch (id) {
    case 'ffa':
      return new FfaMode();
    case 'tdm':
      return new TeamDeathmatchMode();
    case 'ctf':
      return new CaptureTheFlagMode();
    case 'koth':
      return new KingOfTheHillMode();
    case 'br':
      return new BattleRoyaleMode();
    case 'bomb':
      return new TimebombMode();
  }
}
