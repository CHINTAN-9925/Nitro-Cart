import type RAPIER from '@dimforge/rapier3d-compat';
import type * as THREE from 'three';

/**
 * Maps Rapier rigid-body handles to Three.js objects and copies
 * position/rotation from physics to render each frame.
 */
export class PhysicsSync {
  private mappings = new Map<number, THREE.Object3D>();

  register(bodyHandle: number, mesh: THREE.Object3D): void {
    this.mappings.set(bodyHandle, mesh);
  }

  unregister(bodyHandle: number): void {
    this.mappings.delete(bodyHandle);
  }

  sync(world: RAPIER.World): void {
    this.mappings.forEach((mesh, handle) => {
      const body = world.getRigidBody(handle);
      if (!body) return;
      const pos = body.translation();
      const rot = body.rotation();
      mesh.position.set(pos.x, pos.y, pos.z);
      mesh.quaternion.set(rot.x, rot.y, rot.z, rot.w);
    });
  }
}
