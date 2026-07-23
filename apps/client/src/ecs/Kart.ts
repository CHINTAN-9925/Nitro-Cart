import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import {
  KART_PHYSICS,
  STATUS_BOOSTING,
  STATUS_SHIELDED,
  applyKartInput,
  createKartBody,
  heatFromStatus,
  type KartMod,
  type PlayerInput,
  type Vec3,
} from '@nitro-clash/shared';
import { createKartMesh, spinWheels, steerFrontWheels, type KartMesh } from './kartMesh';
import { makeHeatFlames, makeShieldSphere, setHeatFlames } from '../effects/statusFx';

const K = KART_PHYSICS;

// Reused scratch to keep syncMesh allocation-free at 60 fps.
const _q = new THREE.Quaternion();
const _spin = new THREE.Quaternion();
const _up = new THREE.Vector3(0, 1, 0);

/**
 * The LOCAL player's kart. Its motion is produced entirely by the shared
 * {@link applyKartInput} step so client prediction stays bit-compatible with
 * the authoritative server. This class only adds client-side concerns: the
 * mesh and the cosmetic roll-into-turn.
 */
export class Kart {
  readonly body: RAPIER.RigidBody;
  readonly mesh: THREE.Group;
  private readonly chassis: THREE.Group;
  private readonly kartMesh: KartMesh;
  private readonly shield: THREE.Mesh;
  private readonly heatFlames: THREE.Group;
  private visualRoll = 0;
  private recoil = 0;
  private lastSteering = 0;

  constructor(world: RAPIER.World, scene: THREE.Scene, position: Vec3, yawRad = 0) {
    this.body = createKartBody(world, position, yawRad);
    this.kartMesh = createKartMesh(0xff4444);
    this.mesh = this.kartMesh.group;
    this.chassis = this.kartMesh.chassis;
    this.shield = makeShieldSphere();
    this.shield.visible = false;
    this.heatFlames = makeHeatFlames();
    this.mesh.add(this.shield, this.heatFlames);
    scene.add(this.mesh);
  }

  applyInput(input: PlayerInput, dt: number, mod?: KartMod): void {
    // Physics is the shared, authoritative step — identical to the server. The
    // optional modifier (boost speed / stun coast) is predicted locally from the
    // status byte so the local player feels boost/stun instantly.
    applyKartInput(this.body, input, dt, mod);

    // Client-only cosmetic: roll the chassis into the turn.
    const speedRatio = Math.min(Math.abs(this.getForwardSpeed()) / K.maxSpeed, 1);
    const targetRoll = -input.steering * 0.18 * speedRatio;
    this.visualRoll = THREE.MathUtils.lerp(this.visualRoll, targetRoll, Math.min(1, dt * 8));
    this.lastSteering = input.steering;
  }

  /**
   * Cosmetic weapon-launch recoil: the chassis pitches up and jolts back, then
   * eases out over ~0.3s. Purely visual — the physics body never moves.
   */
  kick(strength = 1): void {
    this.recoil = Math.min(1, this.recoil + 0.75 * strength);
  }

  /** Per-frame cosmetics (recoil decay, wheel roll/steer). Call once per render frame. */
  updateVisuals(dt: number): void {
    this.recoil = Math.max(0, this.recoil - dt * 3.5);
    spinWheels(this.kartMesh, this.getForwardSpeed(), dt);
    steerFrontWheels(this.kartMesh, this.lastSteering);
  }

  /** Reflect authoritative combat status on the local kart visuals. */
  setStatus(status: number): void {
    this.shield.visible = (status & STATUS_SHIELDED) !== 0;
    setHeatFlames(this.heatFlames, heatFromStatus(status));
    const boosting = (status & STATUS_BOOSTING) !== 0;
    this.chassis.traverse((o) => {
      // Skip decorative always-on glow (headlights, exhaust tips).
      if (o instanceof THREE.Mesh && !o.userData.staticEmissive) {
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.emissive) {
          m.emissive.setHex(boosting ? 0xff6622 : 0x000000);
          m.emissiveIntensity = boosting ? 0.8 : 0;
        }
      }
    });
  }

  getForwardVector(): THREE.Vector3 {
    const r = this.body.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    return new THREE.Vector3(0, 0, -1).applyQuaternion(q);
  }

  /** Horizontal speed magnitude (units/sec). */
  getSpeed(): number {
    const v = this.body.linvel();
    return Math.sqrt(v.x * v.x + v.z * v.z);
  }

  /** Signed speed along the heading (negative = reversing). */
  getForwardSpeed(forward = this.getForwardVector()): number {
    const v = this.body.linvel();
    return v.x * forward.x + v.z * forward.z;
  }

  /**
   * Push the physics transform onto the render mesh. Physics steps at the fixed
   * SIM_DT (30 Hz, to match the server) while we render at ~60 fps, so a raw copy
   * makes the local kart jump every OTHER frame — a 30 Hz stutter against a 60 Hz
   * world/camera that reads as "lag". To smooth it we extrapolate the mesh
   * forward by `alpha` seconds — the render time already elapsed past the last
   * simulated step — using the body's current linear/angular velocity. Unlike
   * interpolation this adds zero input latency (we lead, never trail): the kart
   * stays exactly as responsive while moving at a smooth 60 fps. Small overshoot
   * on a hard collision is corrected on the very next physics step.
   */
  syncMesh(alpha = 0): void {
    const p = this.body.translation();
    const r = this.body.rotation();
    _q.set(r.x, r.y, r.z, r.w);
    if (alpha > 0) {
      const v = this.body.linvel();
      // Extrapolate horizontally only — vertical velocity is dominated by
      // gravity within a step, so leave Y on the authoritative body value.
      this.mesh.position.set(p.x + v.x * alpha, p.y, p.z + v.z * alpha);
      const w = this.body.angvel();
      if (w.y !== 0) {
        _spin.setFromAxisAngle(_up, w.y * alpha);
        _q.premultiply(_spin);
      }
    } else {
      this.mesh.position.set(p.x, p.y, p.z);
    }
    this.mesh.quaternion.copy(_q);
    this.chassis.rotation.z = this.visualRoll;
    // Launch recoil: pitch the nose up and jolt the chassis back slightly.
    const k = this.recoil * this.recoil; // ease-out curve
    this.chassis.rotation.x = -k * 0.14;
    this.chassis.position.z = k * 0.16;
  }
}
