import * as THREE from 'three';
import { WeaponType } from '@nitro-clash/shared';

/**
 * One signature color per weapon, used everywhere a weapon is shown (crate
 * icon, HUD slot, pickup FX) so players learn "orange rocket = missile,
 * cyan bubble = shield" once and recognize it at speed.
 */
export const WEAPON_COLORS: Record<WeaponType, number> = {
  [WeaponType.MISSILE]: 0xff5533,
  [WeaponType.MACHINE_GUN]: 0xffcc44,
  [WeaponType.MINE]: 0xff3355,
  [WeaponType.SHIELD]: 0x44ccff,
  [WeaponType.BOOST]: 0x55ff66,
  [WeaponType.EMP]: 0x7788ff,
  [WeaponType.LASER]: 0xff44cc,
  [WeaponType.SINGULARITY]: 0xa970ff,
  [WeaponType.NOVA]: 0x7df9ff, // the ultimate — electric white-cyan
  [WeaponType.BOMB]: 0xff5522, // Timebomb — fuse-orange
};

function std(color: number, emissiveIntensity = 0.9, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) {
  return new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity,
    roughness: 0.45,
    ...opts,
  });
}

function dark(color = 0x30343c) {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.55, metalness: 0.45 });
}

function put(group: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  group.add(m);
  return m;
}

/**
 * A miniature 3D pictogram of the weapon (~0.7u tall, centered on origin) so a
 * crate's contents are identifiable from across the arena. Pure primitives —
 * no assets — one silhouette + one signature color per weapon.
 */
export function buildWeaponIcon(weapon: WeaponType): THREE.Group {
  const g = new THREE.Group();
  const c = WEAPON_COLORS[weapon];

  switch (weapon) {
    case WeaponType.MISSILE: {
      // Standing rocket: body, nosecone, three fins.
      put(g, new THREE.CylinderGeometry(0.13, 0.13, 0.42, 10), std(c, 0.6), 0, -0.02, 0);
      put(g, new THREE.ConeGeometry(0.13, 0.26, 10), std(c, 1.1), 0, 0.32, 0);
      const finMat = dark();
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * Math.PI * 2;
        const fin = put(g, new THREE.BoxGeometry(0.05, 0.18, 0.16), finMat, Math.cos(a) * 0.15, -0.2, Math.sin(a) * 0.15);
        fin.rotation.y = -a;
      }
      break;
    }
    case WeaponType.MACHINE_GUN: {
      // Twin horizontal barrels on a receiver block.
      put(g, new THREE.BoxGeometry(0.3, 0.22, 0.24), dark(), -0.12, 0, 0);
      const barrel = new THREE.CylinderGeometry(0.045, 0.045, 0.5, 8);
      for (const zOff of [-0.06, 0.06]) {
        const b = put(g, barrel, std(c, 0.7, { metalness: 0.5 }), 0.15, 0.03, zOff);
        b.rotation.z = Math.PI / 2;
      }
      put(g, new THREE.BoxGeometry(0.1, 0.16, 0.1), std(c, 0.5), -0.12, -0.19, 0); // magazine
      break;
    }
    case WeaponType.MINE: {
      // Naval mine: dark sphere bristling with glowing spikes.
      put(g, new THREE.SphereGeometry(0.24, 12, 10), dark(0x3a2228));
      const spike = new THREE.ConeGeometry(0.05, 0.16, 6);
      const mat = std(c, 1.2);
      const dirs = [
        [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
        [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0.7, 0.7], [0, 0.7, -0.7],
      ];
      for (const [x, y, z] of dirs) {
        const s = put(g, spike, mat, x * 0.28, y * 0.28, z * 0.28);
        s.lookAt(x, y, z);
        s.rotateX(Math.PI / 2);
      }
      break;
    }
    case WeaponType.SHIELD: {
      // Protective bubble: translucent sphere + solid equator ring.
      put(g, new THREE.SphereGeometry(0.3, 14, 12), std(c, 0.5, { transparent: true, opacity: 0.35, depthWrite: false }));
      const ring = put(g, new THREE.TorusGeometry(0.3, 0.035, 8, 24), std(c, 1.1));
      ring.rotation.x = Math.PI / 2;
      put(g, new THREE.SphereGeometry(0.08, 8, 8), std(c, 1.3)); // core
      break;
    }
    case WeaponType.BOOST: {
      // Upward flame: outer tongue + hotter inner tongue + white-hot tip.
      const outer = put(g, new THREE.ConeGeometry(0.2, 0.52, 9), std(c, 0.9), 0, -0.02, 0);
      outer.scale.z = 0.75;
      const inner = put(g, new THREE.ConeGeometry(0.11, 0.34, 8), std(0xd8ffcf, 1.2), 0, -0.06, 0);
      inner.scale.z = 0.75;
      put(g, new THREE.SphereGeometry(0.05, 8, 8), std(0xffffff, 1.5), 0, 0.28, 0);
      break;
    }
    case WeaponType.EMP: {
      // Electric burst: core + orbit ring studded with arc nodes.
      put(g, new THREE.SphereGeometry(0.12, 10, 8), std(0xdfe6ff, 1.4));
      const ring = put(g, new THREE.TorusGeometry(0.3, 0.025, 8, 26), std(c, 1.0));
      ring.rotation.x = Math.PI / 2.6;
      const node = new THREE.SphereGeometry(0.05, 6, 6);
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2;
        const p = new THREE.Vector3(Math.cos(a) * 0.3, 0, Math.sin(a) * 0.3).applyEuler(ring.rotation);
        put(g, node, std(c, 1.3), p.x, p.y, p.z);
      }
      break;
    }
    case WeaponType.LASER: {
      // Emitter block firing a bright beam prism.
      put(g, new THREE.BoxGeometry(0.2, 0.2, 0.2), dark(), -0.2, 0, 0);
      const beam = put(g, new THREE.CylinderGeometry(0.035, 0.035, 0.55, 6), std(c, 1.4), 0.15, 0, 0);
      beam.rotation.z = Math.PI / 2;
      break;
    }
    case WeaponType.NOVA: {
      // Never offered by crates (it's earned via the style meter), but kept so
      // the icon set stays total: a bright core inside a blast ring.
      put(g, new THREE.SphereGeometry(0.14, 10, 8), std(0xffffff, 1.5));
      const ring = put(g, new THREE.TorusGeometry(0.32, 0.04, 8, 26), std(c, 1.3));
      ring.rotation.x = Math.PI / 2;
      break;
    }
    case WeaponType.BOMB: {
      // Never in crates (mode-owned), kept so the icon set stays total: a round
      // black bomb with a stubby fuse.
      put(g, new THREE.SphereGeometry(0.22, 12, 10), std(0x16161c, 0.6, { emissive: 0x0 }));
      const fuse = put(g, new THREE.CylinderGeometry(0.03, 0.03, 0.16, 6), std(c, 1.4));
      fuse.position.y = 0.28;
      break;
    }
    case WeaponType.SINGULARITY: {
      // Miniature of the projectile: near-black core + tilted accretion rings.
      put(g, new THREE.SphereGeometry(0.17, 12, 10), std(0x0a0512, 0.9, { emissive: 0x4b1a99 }));
      const ringMat = std(c, 1.3);
      const r1 = put(g, new THREE.TorusGeometry(0.3, 0.03, 8, 24), ringMat);
      r1.rotation.x = Math.PI / 2;
      const r2 = put(g, new THREE.TorusGeometry(0.24, 0.025, 8, 24), ringMat);
      r2.rotation.x = Math.PI / 3;
      r2.rotation.y = Math.PI / 4;
      break;
    }
  }
  return g;
}

/** Dispose every geometry/material under a group (icons are rebuilt on swap). */
export function disposeGroup(g: THREE.Object3D): void {
  g.traverse((o) => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
  });
}
