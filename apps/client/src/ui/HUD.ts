import { createSpeedMeter } from './SpeedMeter';
import { createHealthBar } from './HealthBar';
import { createWeaponSlot } from './WeaponSlot';
import { createKillFeed } from './KillFeed';
import { createCrosshair } from './Crosshair';
import { createMatchTimer } from './MatchTimer';
import { createObjectiveBanner } from './ObjectiveBanner';
import { createScoreboard } from './Scoreboard';
import { createDeathScreen } from './DeathScreen';
import { createMatchOverlay } from './MatchOverlay';
import { createStyleMeter } from './StyleMeter';

export interface HUDOptions {
  /** Local player's wire id, resolved lazily (assigned after the join handshake). */
  localNetId: () => number | null;
}

/**
 * Mounts the HUD overlay. The container has pointer-events:none (set in
 * index.html) so it never intercepts driving input. All child components read
 * from the shared game store; Phase 3 adds the scoreboard, death screen, and
 * match-lifecycle overlay.
 */
export function mountHUD(root: HTMLElement, opts: HUDOptions): void {
  root.append(
    createHealthBar(),
    createMatchTimer(),
    createObjectiveBanner(),
    createKillFeed(),
    createSpeedMeter(),
    createWeaponSlot(),
    createStyleMeter(),
    createCrosshair(),
    createScoreboard(),
    createDeathScreen(),
    createMatchOverlay(opts.localNetId),
  );
}
