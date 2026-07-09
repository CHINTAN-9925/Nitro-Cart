import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import type { ArenaMap, MapBox, SpawnPoint, PickupSpawn, Vec3 } from '@nitro-clash/shared';
import scrapyard from './scrapyard.json';

const COLORS = {
  ground: 0x3a3f4b,
  wall: 0x8a5a44,
  obstacle: 0x5a7d9a,
  ramp: 0xb08d57,
  pickupMarker: 0x44ff88,
};

/**
 * Builds arena geometry (Three meshes) and matching Rapier static colliders
 * purely from map JSON. Nothing about the map is hardcoded in the render loop.
 */
export class ArenaLoader {
  readonly map: ArenaMap;
  readonly spawnPoints: SpawnPoint[];
  readonly pickupSpawns: PickupSpawn[];

  private constructor(map: ArenaMap) {
    this.map = map;
    this.spawnPoints = map.spawnPoints;
    this.pickupSpawns = map.pickupSpawns;
  }

  static load(world: RAPIER.World, scene: THREE.Scene, map: ArenaMap = scrapyard as ArenaMap): ArenaLoader {
    const loader = new ArenaLoader(map);
    loader.buildGround(world, scene);
    for (const wall of map.walls) loader.buildBox(world, scene, wall, COLORS.wall);
    for (const ob of map.obstacles) {
      loader.buildBox(world, scene, ob, ob.type === 'ramp' ? COLORS.ramp : COLORS.obstacle);
    }
    loader.buildPickupMarkers(scene);
    return loader;
  }

  private buildGround(world: RAPIER.World, scene: THREE.Scene): void {
    const [w, h] = this.map.size;
    // Visual plane
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshStandardMaterial({ color: COLORS.ground, roughness: 0.95 });
    const ground = new THREE.Mesh(geo, mat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // Grid for spatial reference
    const grid = new THREE.GridHelper(Math.max(w, h), Math.max(w, h) / 2, 0x556070, 0x2c313a);
    grid.position.y = 0.02;
    scene.add(grid);

    // Static collider (thin cuboid)
    const desc = RAPIER.ColliderDesc.cuboid(w / 2, 0.1, h / 2).setTranslation(0, -0.1, 0);
    world.createCollider(desc);
  }

  private buildBox(world: RAPIER.World, scene: THREE.Scene, box: MapBox, color: number): void {
    const [px, py, pz] = box.position;
    const [sx, sy, sz] = box.size;

    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(sx, sy, sz),
      new THREE.MeshStandardMaterial({ color, roughness: 0.8 }),
    );
    mesh.position.set(px, py, pz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    const desc = RAPIER.ColliderDesc.cuboid(sx / 2, sy / 2, sz / 2).setTranslation(px, py, pz);

    if (box.type === 'ramp' && box.angle) {
      const rad = THREE.MathUtils.degToRad(box.angle);
      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rad, 0, 0));
      mesh.quaternion.copy(q);
      desc.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w });
    }

    scene.add(mesh);
    world.createCollider(desc);
  }

  /** Non-colliding visual markers so pickup spawn locations are visible. */
  private buildPickupMarkers(scene: THREE.Scene): void {
    for (const p of this.pickupSpawns) {
      const marker = new THREE.Mesh(
        new THREE.TorusGeometry(0.6, 0.08, 8, 24),
        new THREE.MeshStandardMaterial({ color: COLORS.pickupMarker, emissive: 0x114422 }),
      );
      marker.rotation.x = Math.PI / 2;
      marker.position.set(p.x, 0.3, p.z);
      scene.add(marker);
    }
  }

  /** First spawn point as a Vec3 (kart starts slightly above ground). */
  getSpawn(index = 0): { position: Vec3; angle: number } {
    const s = this.spawnPoints[index % this.spawnPoints.length];
    return { position: { x: s.x, y: 1, z: s.z }, angle: s.angle };
  }
}
