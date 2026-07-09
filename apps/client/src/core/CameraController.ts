import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';

/**
 * Third-person chase camera. Smoothly follows a target from a fixed local-space
 * offset, avoids clipping through geometry via a raycast, and supports a
 * decaying shake (stubbed for Phase 1, wired for later combat feedback).
 */
export class CameraController {
  private offset = new THREE.Vector3(0, 6, 11); // behind & above (local space)
  private lookOffset = new THREE.Vector3(0, 1.2, 0);
  private smoothSpeed = 6;

  private shakeIntensity = 0;
  private shakeDecay = 3;

  private readonly ray: RAPIER.Ray;

  constructor(
    private camera: THREE.PerspectiveCamera,
    private physics: RAPIER.World,
    RapierNS: typeof RAPIER,
  ) {
    this.ray = new RapierNS.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 });
  }

  addShake(intensity: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  update(target: THREE.Object3D, dt: number): void {
    // Desired position: offset rotated into the target's frame.
    const desired = this.offset.clone().applyQuaternion(target.quaternion).add(target.position);

    // Wall-clip avoidance: cast from just above the target to the desired camera
    // spot; if something is in the way, pull the camera in to the hit point.
    const origin = target.position.clone().add(new THREE.Vector3(0, 1.2, 0));
    const toCam = desired.clone().sub(origin);
    const dist = toCam.length();
    if (dist > 0.001) {
      const dir = toCam.clone().normalize();
      this.ray.origin = { x: origin.x, y: origin.y, z: origin.z };
      this.ray.dir = { x: dir.x, y: dir.y, z: dir.z };
      const hit = this.physics.castRay(this.ray, dist, true);
      if (hit) {
        const hitDist = Math.max(0.5, hit.timeOfImpact - 0.3);
        desired.copy(origin).add(dir.multiplyScalar(hitDist));
      }
    }

    // Smooth follow.
    this.camera.position.lerp(desired, Math.min(1, this.smoothSpeed * dt));

    const lookTarget = target.position.clone().add(this.lookOffset);
    this.camera.lookAt(lookTarget);

    // Apply & decay shake.
    if (this.shakeIntensity > 0.0001) {
      this.camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      this.camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity = Math.max(0, this.shakeIntensity - this.shakeDecay * dt);
    }
  }
}
