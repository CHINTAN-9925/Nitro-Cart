import * as THREE from 'three';
import {
  STATUS_BOOSTING,
  STATUS_DEAD,
  STATUS_SHIELDED,
  yawToQuat,
  type Vec3,
} from '@nitro-clash/shared';
import { heatFromStatus } from '@nitro-clash/shared';
import { createKartMesh, spinWheels, type KartMesh } from './kartMesh';
import { makeHeatFlames, makeShieldSphere, setHeatFlames } from '../effects/statusFx';

/**
 * Another player's kart. Purely visual — it has NO Rapier body. Its transform is
 * driven entirely by interpolated snapshot state, so the client's physics world
 * contains only the local kart (keeping prediction replays cheap and correct).
 */
export class RemoteKart {
  readonly mesh: THREE.Group;
  private readonly kartMesh: KartMesh;
  private readonly shield: THREE.Mesh;
  private readonly heatFlames: THREE.Group;
  private lastPos: Vec3 | null = null;
  private lastStateAt = 0;

  constructor(private readonly scene: THREE.Scene, color = 0x44aaff) {
    this.kartMesh = createKartMesh(color);
    this.mesh = this.kartMesh.group;
    this.shield = makeShieldSphere();
    this.shield.visible = false;
    this.heatFlames = makeHeatFlames();
    this.mesh.add(this.shield, this.heatFlames);
    scene.add(this.mesh);
  }

  setState(position: Vec3, yaw: number): void {
    this.mesh.position.set(position.x, position.y, position.z);
    const q = yawToQuat(yaw);
    this.mesh.quaternion.set(q.x, q.y, q.z, q.w);

    // Roll the wheels from interpolated motion (signed along the kart's own
    // forward axis so reversing spins them backwards). Snapshot state carries
    // no wheel data — this is derived, purely cosmetic.
    const now = performance.now();
    if (this.lastPos) {
      const dt = Math.min(0.1, (now - this.lastStateAt) / 1000);
      if (dt > 0) {
        const dx = position.x - this.lastPos.x;
        const dz = position.z - this.lastPos.z;
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.mesh.quaternion);
        const dist = dx * fwd.x + dz * fwd.z;
        if (Math.abs(dist) < 3) spinWheels(this.kartMesh, dist / dt, dt); // skip teleports
      }
    }
    this.lastPos = { ...position };
    this.lastStateAt = now;
  }

  /** Reflect authoritative combat status (shield shell, boost glow, heat fire, death). */
  setStatus(status: number): void {
    this.shield.visible = (status & STATUS_SHIELDED) !== 0;
    this.mesh.visible = (status & STATUS_DEAD) === 0;
    setHeatFlames(this.heatFlames, heatFromStatus(status));
    const boosting = (status & STATUS_BOOSTING) !== 0;
    this.mesh.traverse((o) => {
      // Skip the shield shell and decorative always-on glow (headlights, exhausts).
      if (o instanceof THREE.Mesh && o !== this.shield && !o.userData.staticEmissive) {
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.emissive) {
          m.emissive.setHex(boosting ? 0xff6622 : 0x000000);
          m.emissiveIntensity = boosting ? 0.8 : 0;
        }
      }
    });
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        (obj.material as THREE.Material).dispose();
      }
    });
  }
}
