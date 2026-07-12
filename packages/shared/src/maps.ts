import RAPIER from '@dimforge/rapier3d-compat';
import scrapyard from './scrapyard.json';
import neonDocks from './neon_docks.json';
import volcano from './volcano.json';
import skyPlatform from './sky_platform.json';
import reactorCore from './reactor_core.json';
import eventHorizon from './event_horizon.json';
import type { ArenaMap, DecorKind, MapBox, MapDecor, MapHazard } from './types';

/** All shipped arenas, keyed by lowercase id. */
export const MAPS: Record<string, ArenaMap> = {
  scrapyard: scrapyard as ArenaMap,
  neon_docks: neonDocks as ArenaMap,
  volcano: volcano as ArenaMap,
  sky_platform: skyPlatform as ArenaMap,
  reactor_core: reactorCore as ArenaMap,
  event_horizon: eventHorizon as ArenaMap,
};

export const SCRAPYARD = MAPS.scrapyard;

/** Stable list of map ids, for the client map-picker and eval enumeration. */
export const MAP_IDS = Object.keys(MAPS);

export function getMap(name: string): ArenaMap {
  const map = MAPS[name.toLowerCase()];
  if (!map) throw new Error(`Unknown map: ${name}`);
  return map;
}

/**
 * The hazard a world point is currently inside (or null). Hazards are handled by
 * the server as an authoritative AABB test each tick (same proximity approach as
 * mines) rather than a Rapier sensor: solid ground stays under every map, so a
 * hazard is a "don't drive here" zone, not a hole to fall through. Pure + shared
 * so the eval can assert the geometry.
 */
export function hazardAt(map: ArenaMap, x: number, y: number, z: number): MapHazard | null {
  if (!map.hazards) return null;
  for (const h of map.hazards) {
    const [px, py, pz] = h.position;
    const [sx, sy, sz] = h.size;
    if (
      Math.abs(x - px) <= sx / 2 &&
      Math.abs(z - pz) <= sz / 2 &&
      // Generous vertical band so a kart sitting on the ground over the zone counts.
      y - py <= sy / 2 + 2 &&
      y - py >= -sy / 2 - 1
    ) {
      return h;
    }
  }
  return null;
}

/**
 * Collider footprint of SOLID decor kinds (cylinder radius/height at scale 1).
 * Soft dressing (lamp/bush) is intentionally absent — drive-through. Shared so
 * both runtimes block on the exact same trunks.
 */
export const DECOR_COLLIDERS: Partial<Record<DecorKind, { r: number; h: number }>> = {
  tree: { r: 0.35, h: 3.0 },
  pine: { r: 0.4, h: 3.6 },
  palm: { r: 0.3, h: 3.2 },
  rock: { r: 0.95, h: 1.4 },
  crystal: { r: 0.55, h: 2.4 },
  pillar: { r: 0.6, h: 4.0 },
};

/** The solid-collider footprint for one decor item (null = drive-through). */
export function decorCollider(d: MapDecor): { r: number; h: number } | null {
  const c = DECOR_COLLIDERS[d.kind];
  if (!c) return null;
  const s = d.scale ?? 1;
  return { r: c.r * s, h: c.h * s };
}

/**
 * Build the arena's STATIC colliders into a Rapier world. Headless — no
 * rendering — so the server and the client's ArenaLoader share it verbatim and
 * therefore agree on collision geometry down to the ramp angles.
 */
export function buildStaticColliders(world: RAPIER.World, map: ArenaMap): void {
  // Ground: thin cuboid centered under the arena.
  const [w, h] = map.size;
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(w / 2, 0.1, h / 2).setTranslation(0, -0.1, 0),
  );

  for (const box of map.walls) buildBoxCollider(world, box);
  for (const box of map.obstacles) buildBoxCollider(world, box);
  for (const d of map.decor ?? []) {
    const c = decorCollider(d);
    if (!c) continue;
    world.createCollider(
      RAPIER.ColliderDesc.cylinder(c.h / 2, c.r).setTranslation(d.position[0], c.h / 2, d.position[1]),
    );
  }
}

function buildBoxCollider(world: RAPIER.World, box: MapBox): void {
  const [px, py, pz] = box.position;
  const [sx, sy, sz] = box.size;
  const desc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2).setTranslation(px, py, pz);

  if (box.type === 'ramp' && box.angle) {
    // Pitch about +X, matching the client's THREE.Euler(rad, 0, 0).
    const rad = (box.angle * Math.PI) / 180;
    desc.setRotation({ x: Math.sin(rad / 2), y: 0, z: 0, w: Math.cos(rad / 2) });
  }

  world.createCollider(desc);
}
