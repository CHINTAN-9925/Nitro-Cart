import * as THREE from 'three';
import { WeaponType, type Vec3, type WireProjectile } from '@nitro-clash/shared';

interface Tracked {
  mesh: THREE.Mesh;
  type: WeaponType;
  target: THREE.Vector3; // latest authoritative position (from snapshot)
  lastSeen: number; // frame counter for stale cleanup
  trailTimer: number; // seconds until the next exhaust puff
}

/** A projectile that appeared this snapshot — the Engine spawns launch FX. */
export interface SpawnedProjectile {
  position: Vec3;
  type: WeaponType;
  ownerNetId: number;
}

/**
 * Renders server-owned projectiles (missiles) and mines from snapshot data.
 * Clients NEVER simulate their own — the wire carries position only, so between
 * the ~15 Hz snapshots we smoothly ease each missile toward its latest
 * authoritative position. A mine (type MINE) renders as a pulsing ground disc;
 * a missile is a rocket cone oriented along its flight with an exhaust trail
 * (emitted through `onTrail`, wired to CombatFX by the Engine).
 */
export class ProjectileField {
  private readonly tracked = new Map<number, Tracked>();
  private frame = 0;
  private pulse = 0;

  /** Called ~every 30ms per missile with its position — exhaust FX hook.
   *  `color` overrides the default puff tint (singularity trails run violet). */
  onTrail: (pos: Vec3, color?: number) => void = () => {};

  constructor(private readonly scene: THREE.Scene) {}

  /**
   * Reconcile tracked meshes against the authoritative projectile list.
   * Returns the world positions of projectiles that vanished this snapshot
   * (exploded / expired / mine triggered) so the Engine can spawn impact FX,
   * and the ones that APPEARED so it can spawn launch FX.
   */
  sync(projectiles: WireProjectile[] | undefined): {
    removed: THREE.Vector3[];
    spawned: SpawnedProjectile[];
  } {
    this.frame++;
    const spawned: SpawnedProjectile[] = [];
    if (projectiles) {
      for (const pr of projectiles) {
        let t = this.tracked.get(pr.id);
        if (!t) {
          t = this.spawn(pr);
          this.tracked.set(pr.id, t);
          spawned.push({ position: pr.position, type: pr.type, ownerNetId: pr.ownerNetId });
        }
        t.target.set(pr.position.x, pr.position.y, pr.position.z);
        t.lastSeen = this.frame;
      }
    }
    // Remove anything the server no longer reports (exploded/expired).
    const removed: THREE.Vector3[] = [];
    for (const [id, t] of this.tracked) {
      if (t.lastSeen !== this.frame) {
        removed.push(t.mesh.position.clone());
        this.dispose(t);
        this.tracked.delete(id);
      }
    }
    return { removed, spawned };
  }

  update(dt: number): void {
    this.pulse += dt;
    for (const t of this.tracked.values()) {
      if (t.type === WeaponType.MINE) {
        const s = 1 + Math.sin(this.pulse * 6) * 0.15;
        t.mesh.scale.set(s, 1, s);
        continue;
      }
      if (t.type === WeaponType.SINGULARITY) {
        // Orb in flight AND collapsed vortex share one visual: ease toward the
        // authoritative position (stationary once collapsed), spin the accretion
        // rings, and breathe the whole body with a slow pulse.
        t.mesh.position.lerp(t.target, Math.min(1, dt * 18));
        t.mesh.rotation.y += dt * 7;
        const s = 1 + Math.sin(this.pulse * 9) * 0.12;
        t.mesh.scale.setScalar(s);
        t.trailTimer -= dt;
        if (t.trailTimer <= 0) {
          t.trailTimer = 0.05;
          const p = t.mesh.position;
          this.onTrail({ x: p.x, y: p.y, z: p.z }, 0xa970ff);
        }
        continue;
      }
      // Ease toward the latest authoritative position between snapshots, and
      // point the rocket along its motion (cone geometry noses toward +Y).
      const before = t.mesh.position.clone();
      t.mesh.position.lerp(t.target, Math.min(1, dt * 18));
      const step = t.mesh.position.clone().sub(before);
      if (step.lengthSq() > 1e-6) {
        const q = new THREE.Quaternion().setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          step.normalize(),
        );
        t.mesh.quaternion.slerp(q, 0.5);
      }
      // Exhaust trail: a puff roughly every 30ms of flight.
      t.trailTimer -= dt;
      if (t.trailTimer <= 0) {
        t.trailTimer = 0.03;
        const p = t.mesh.position;
        this.onTrail({ x: p.x, y: p.y, z: p.z });
      }
    }
  }

  private spawn(pr: WireProjectile): Tracked {
    let mesh: THREE.Mesh;
    if (pr.type === WeaponType.MINE) {
      mesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.5, 0.15, 16),
        new THREE.MeshStandardMaterial({ color: 0x882222, emissive: 0xff3322, emissiveIntensity: 0.5 }),
      );
    } else if (pr.type === WeaponType.SINGULARITY) {
      // A near-black core wrapped in two tilted glowing accretion rings.
      mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 16, 16),
        new THREE.MeshStandardMaterial({ color: 0x0a0512, emissive: 0x4b1a99, emissiveIntensity: 0.9 }),
      );
      const ringMat = new THREE.MeshStandardMaterial({
        color: 0xb070ff,
        emissive: 0xa259ff,
        emissiveIntensity: 1.4,
      });
      const ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.05, 8, 28), ringMat);
      ring1.rotation.x = Math.PI / 2;
      const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.04, 8, 28), ringMat);
      ring2.rotation.x = Math.PI / 3;
      ring2.rotation.y = Math.PI / 4;
      mesh.add(ring1, ring2);
    } else {
      // Rocket: a glowing cone nosing along the flight path.
      mesh = new THREE.Mesh(
        new THREE.ConeGeometry(0.16, 0.6, 10),
        new THREE.MeshStandardMaterial({ color: 0xffaa33, emissive: 0xff7711, emissiveIntensity: 1.2 }),
      );
    }
    mesh.position.set(pr.position.x, pr.position.y, pr.position.z);
    this.scene.add(mesh);
    return {
      mesh,
      type: pr.type,
      target: new THREE.Vector3(pr.position.x, pr.position.y, pr.position.z),
      lastSeen: this.frame,
      trailTimer: 0,
    };
  }

  private dispose(t: Tracked): void {
    this.scene.remove(t.mesh);
    // Traverse: the singularity carries ring children with their own geometry.
    t.mesh.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        (o.material as THREE.Material).dispose();
      }
    });
  }
}
