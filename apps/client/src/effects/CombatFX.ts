import * as THREE from 'three';
import type { Vec3 } from '@nitro-clash/shared';

interface Transient {
  obj: THREE.Object3D;
  material: THREE.Material & { opacity: number };
  life: number; // seconds remaining
  ttl: number; // original lifetime
  grow: number; // scale growth per second (impacts)
}

/**
 * Short-lived combat visuals: hitscan tracers and explosion flashes. Everything
 * here is cosmetic — spawned in response to server events (ShotFired, HitConfirm)
 * — and fades out on its own. Owns its own meshes so the Engine just forwards
 * events and calls update() each frame.
 */
export class CombatFX {
  private readonly items: Transient[] = [];

  constructor(private readonly scene: THREE.Scene) {}

  /** A thin fading beam from origin to end (machine gun / laser). */
  spawnTracer(origin: Vec3, end: Vec3, hit: boolean): void {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(origin.x, origin.y, origin.z),
      new THREE.Vector3(end.x, end.y, end.z),
    ]);
    const mat = new THREE.LineBasicMaterial({
      color: hit ? 0xff5544 : 0xffee88,
      transparent: true,
      opacity: 0.9,
    });
    const line = new THREE.Line(geo, mat);
    this.scene.add(line);
    this.items.push({ obj: line, material: mat, life: 0.12, ttl: 0.12, grow: 0 });
    if (hit) this.spawnSpark(end);
  }

  /** An expanding, fading sphere for explosions. */
  spawnImpact(pos: Vec3, radius = 2.5): void {
    const mat = new THREE.MeshBasicMaterial({ color: 0xff9944, transparent: true, opacity: 0.8 });
    const flash = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 16), mat);
    flash.position.set(pos.x, pos.y, pos.z);
    this.scene.add(flash);
    this.items.push({ obj: flash, material: mat, life: 0.35, ttl: 0.35, grow: radius * 2.4 });
  }

  /**
   * Weapon-launch flash: an additive glow burst at the muzzle plus a shock
   * ring that expands along the fire direction. Big enough to read as "a
   * weapon just launched", short enough (~0.2s) to never obscure aiming.
   */
  spawnMuzzleFlash(pos: Vec3, dir: Vec3): void {
    const glowMat = new THREE.MeshBasicMaterial({
      color: 0xffd28a,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), glowMat);
    glow.position.set(pos.x, pos.y, pos.z);
    this.scene.add(glow);
    this.items.push({ obj: glow, material: glowMat, life: 0.12, ttl: 0.12, grow: 7 });

    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xff8833,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.3, 20), ringMat);
    ring.position.set(pos.x, pos.y, pos.z);
    // Ring plane faces the fire direction (geometry normal is +Z).
    ring.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(dir.x, dir.y, dir.z).normalize(),
    );
    this.scene.add(ring);
    this.items.push({ obj: ring, material: ringMat, life: 0.2, ttl: 0.2, grow: 10 });
  }

  /**
   * Nitro Nova shockwave: an expanding ground ring + a bright core flash. Big
   * and unmistakable — an ultimate should read across the whole arena.
   */
  spawnNovaRing(pos: Vec3): void {
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0x7df9ff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.22, 10, 40), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(pos.x, 0.4, pos.z);
    this.scene.add(ring);
    this.items.push({ obj: ring, material: ringMat, life: 0.55, ttl: 0.55, grow: 22 });

    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.6, 16, 16), coreMat);
    core.position.set(pos.x, pos.y, pos.z);
    this.scene.add(core);
    this.items.push({ obj: core, material: coreMat, life: 0.3, ttl: 0.3, grow: 9 });
  }

  /** Small additive exhaust puff (missile trail). Cheap: shared-size sphere. */
  spawnPuff(pos: Vec3, color = 0xff9a44): void {
    const mat = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.65,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const puff = new THREE.Mesh(new THREE.SphereGeometry(0.13, 6, 6), mat);
    puff.position.set(pos.x, pos.y, pos.z);
    this.scene.add(puff);
    this.items.push({ obj: puff, material: mat, life: 0.35, ttl: 0.35, grow: 1.6 });
  }

  private spawnSpark(pos: Vec3): void {
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffcc, transparent: true, opacity: 1 });
    const spark = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), mat);
    spark.position.set(pos.x, pos.y, pos.z);
    this.scene.add(spark);
    this.items.push({ obj: spark, material: mat, life: 0.16, ttl: 0.16, grow: 1.5 });
  }

  update(dt: number): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.life -= dt;
      if (it.life <= 0) {
        this.scene.remove(it.obj);
        disposeObject(it.obj);
        this.items.splice(i, 1);
        continue;
      }
      const k = it.life / it.ttl;
      it.material.opacity = k;
      if (it.grow > 0) {
        const s = it.obj.scale.x + it.grow * dt;
        it.obj.scale.set(s, s, s);
      }
    }
  }
}

function disposeObject(obj: THREE.Object3D): void {
  if (obj instanceof THREE.Mesh || obj instanceof THREE.Line) {
    obj.geometry.dispose();
    (obj.material as THREE.Material).dispose();
  }
}
