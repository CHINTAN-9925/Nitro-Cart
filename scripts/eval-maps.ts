/**
 * All-maps geometry sanity harness (visual-beauty pass).
 *
 * For EVERY registered arena:
 *   1. Spawn points sit clear of walls/obstacles AND solid decor colliders.
 *   2. Pickup spawns likewise.
 *   3. Spawn points are not inside any hazard.
 *   4. Positions stay inside the wire quantizer's ±128u envelope.
 *   5. DRIVE test: a real kart placed at each spawn, driving straight for
 *      1.2s in the map's collision world, travels ≥5u — catches spawns that
 *      face a wall, a tree trunk, or a lamp-post head-on.
 *
 * Run: npx tsx scripts/eval-maps.ts
 */
import RAPIER from '@dimforge/rapier3d-compat';
import {
  MAPS,
  SIM_DT,
  applyKartInput,
  buildStaticColliders,
  createKartBody,
  decorCollider,
  hazardAt,
  yawToQuat,
  type ArenaMap,
} from '@nitro-clash/shared';

let passed = 0;
let failed = 0;
const fails: string[] = [];
function check(id: string, ok: boolean, note = ''): void {
  if (ok) passed++;
  else {
    failed++;
    fails.push(`${id}: ${note}`);
  }
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${id}${note ? '   ' + note : ''}`);
}

/** Is (x,z) at least `margin` from every solid footprint in the map? */
function clearOfSolids(map: ArenaMap, x: number, z: number, margin: number): string | null {
  for (const b of [...map.walls, ...map.obstacles]) {
    const [px, , pz] = b.position;
    const [sx, , sz] = b.size;
    if (Math.abs(x - px) <= sx / 2 + margin && Math.abs(z - pz) <= sz / 2 + margin) {
      return `box@(${px},${pz})`;
    }
  }
  for (const d of map.decor ?? []) {
    const c = decorCollider(d);
    if (!c) continue;
    const [dx, dz] = d.position;
    if (Math.hypot(x - dx, z - dz) <= c.r + margin) return `${d.kind}@(${dx},${dz})`;
  }
  return null;
}

async function main(): Promise<void> {
  await RAPIER.init();

  for (const [id, map] of Object.entries(MAPS)) {
    // 1+2: static clearance (kart needs ~0.9u; pickups just need reachability).
    let bad: string | null = null;
    for (const s of map.spawnPoints) {
      const hit = clearOfSolids(map, s.x, s.z, 0.9);
      if (hit) bad = `spawn(${s.x},${s.z}) vs ${hit}`;
    }
    check(`${id}: spawns clear of geometry+decor`, bad === null, bad ?? '');

    bad = null;
    for (const p of map.pickupSpawns) {
      const hit = clearOfSolids(map, p.x, p.z, 0.7);
      if (hit) bad = `pickup(${p.x},${p.z}) vs ${hit}`;
    }
    check(`${id}: pickups clear of geometry+decor`, bad === null, bad ?? '');

    // 3: spawns never start inside a hazard.
    bad = null;
    for (const s of map.spawnPoints) {
      if (hazardAt(map, s.x, 0.5, s.z)) bad = `spawn(${s.x},${s.z})`;
    }
    check(`${id}: spawns hazard-free`, bad === null, bad ?? '');

    // 4: wire envelope (POS_SCALE=256 quantizes int16 → ±128u).
    check(`${id}: fits the wire quantizer`, Math.max(...map.size) / 2 + 8 < 128);

    // 5: drive test from every spawn.
    const world = new RAPIER.World(new RAPIER.Vector3(0, -9.81, 0));
    world.integrationParameters.dt = SIM_DT;
    buildStaticColliders(world, map);
    bad = null;
    for (const s of map.spawnPoints) {
      const yaw = (s.angle * Math.PI) / 180;
      const body = createKartBody(world, { x: s.x, y: 1, z: s.z }, yaw);
      body.setRotation(yawToQuat(yaw), true);
      const steps = Math.round(1.2 / SIM_DT);
      for (let i = 0; i < steps; i++) {
        applyKartInput(
          body,
          { seq: i, timestamp: 0, throttle: 1, steering: 0, brake: false, fire: false, aimAngle: 0 },
          SIM_DT,
        );
        world.step();
      }
      const p = body.translation();
      const dist = Math.hypot(p.x - s.x, p.z - s.z);
      if (dist < 5) bad = `spawn(${s.x},${s.z},${s.angle}°) only moved ${dist.toFixed(1)}u`;
      world.removeRigidBody(body);
    }
    check(`${id}: every spawn drives freely`, bad === null, bad ?? '');
    world.free();
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (fails.length) {
    for (const f of fails) console.log('  FAIL ' + f);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
