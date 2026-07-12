import * as THREE from 'three';

/**
 * Lock-on indicator: a pulsing ring that hovers over the kart the local
 * player's weapon would auto-aim at (the Engine computes WHO with the same
 * shared `selectTarget` the server uses, so the reticle never lies).
 */
export class LockReticle {
  private readonly ring: THREE.Mesh;
  private readonly mat: THREE.MeshBasicMaterial;
  private t = 0;

  constructor(scene: THREE.Scene) {
    this.mat = new THREE.MeshBasicMaterial({
      color: 0xff3333,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthTest: false, // always visible, even through geometry the kart peeks behind
    });
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.72, 24), this.mat);
    this.ring.rotation.x = -Math.PI / 2; // flat, hovering over the target
    this.ring.renderOrder = 999;
    this.ring.visible = false;
    scene.add(this.ring);
  }

  /** Show the reticle above `pos` (a kart mesh position). */
  showAt(pos: THREE.Vector3): void {
    this.ring.visible = true;
    this.ring.position.set(pos.x, pos.y + 1.9, pos.z);
  }

  hide(): void {
    this.ring.visible = false;
  }

  update(dt: number): void {
    if (!this.ring.visible) return;
    this.t += dt;
    const pulse = 1 + 0.12 * Math.sin(this.t * 7);
    this.ring.scale.setScalar(pulse);
    this.ring.rotation.z += dt * 1.5;
    this.mat.opacity = 0.75 + 0.2 * Math.sin(this.t * 7);
  }
}
