import { createSpeedMeter } from './SpeedMeter';
import { createHealthBar } from './HealthBar';
import { createWeaponSlot } from './WeaponSlot';
import { createKillFeed } from './KillFeed';
import { createCrosshair } from './Crosshair';
import { createMatchTimer } from './MatchTimer';

/**
 * Mounts the HUD overlay. The container has pointer-events:none (set in
 * index.html) so it never intercepts driving input. All child components read
 * from the shared game store.
 */
export function mountHUD(root: HTMLElement): void {
  root.append(
    createHealthBar(),
    createMatchTimer(),
    createKillFeed(),
    createSpeedMeter(),
    createWeaponSlot(),
    createCrosshair(),
  );
}
