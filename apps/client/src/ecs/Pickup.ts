import * as THREE from 'three';
import type { ArenaMap, WeaponType, WirePickup } from '@nitro-clash/shared';
import { WEAPON_COLORS, buildWeaponIcon, disposeGroup } from './weaponVisuals';

/** One candidate crate spot: floating weapon pictogram + ground halo ring. */
interface CrateSite {
  root: THREE.Group; // bobbing anchor the icon lives under
  ring: THREE.Mesh; // stays on the ground; tinted to the offered weapon
  icon: THREE.Group | null;
  weapon: WeaponType | null;
}

/**
 * Visual layer for weapon crates. The server owns all pickup state; this
 * renders each ACTIVE spot as a spinning per-weapon 3D pictogram (see
 * weaponVisuals) over a weapon-colored halo ring — no box around it, the icon
 * IS the pickup. Crate placement is randomized server-side across the map's
 * candidate pool, so every site starts hidden and appears only when a snapshot
 * marks it active. Positions derive from the map (id == index into
 * pickupSpawns); the offered weapon rides each snapshot (`WirePickup.weapon`).
 */
export class PickupField {
  private readonly sites: CrateSite[] = [];
  private spin = 0;

  constructor(scene: THREE.Scene, map: ArenaMap) {
    const ringGeo = new THREE.TorusGeometry(0.85, 0.07, 8, 28);
    for (const spawn of map.pickupSpawns) {
      const root = new THREE.Group();
      root.position.set(spawn.x, 1.05, spawn.z);
      root.visible = false; // until the server says this candidate holds a crate

      const ring = new THREE.Mesh(
        ringGeo,
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.4 }),
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(spawn.x, 0.08, spawn.z);
      ring.visible = false;

      scene.add(root, ring);
      this.sites.push({ root, ring, icon: null, weapon: null });
    }
  }

  /** Reflect authoritative crate state: visibility + the offered weapon icon. */
  sync(pickups: WirePickup[] | undefined): void {
    if (!pickups) return;
    for (const pk of pickups) {
      const site = this.sites[pk.id];
      if (!site) continue;
      site.root.visible = pk.active;
      site.ring.visible = pk.active;
      if (!pk.active || pk.weapon === site.weapon) continue;

      // Crate armed here with a (new) weapon — swap the pictogram + ring tint.
      if (site.icon) {
        site.root.remove(site.icon);
        disposeGroup(site.icon);
      }
      site.icon = pk.weapon ? buildWeaponIcon(pk.weapon) : null;
      site.weapon = pk.weapon;
      if (site.icon) {
        site.icon.scale.setScalar(1.6); // the icon IS the crate — read at range
        site.root.add(site.icon);
      }
      if (pk.weapon) {
        const c = new THREE.Color(WEAPON_COLORS[pk.weapon]);
        const mat = site.ring.material as THREE.MeshStandardMaterial;
        mat.color.copy(c);
        mat.emissive.copy(c);
      }
    }
  }

  update(dt: number): void {
    this.spin += dt * 1.5;
    for (const site of this.sites) {
      if (!site.root.visible) continue;
      site.root.position.y = 1.05 + Math.sin(this.spin * 1.5) * 0.15;
      site.root.rotation.y = this.spin;
      // Halo breathes gently so live spots draw the eye without strobing.
      const s = 1 + Math.sin(this.spin * 3) * 0.08;
      site.ring.scale.set(s, s, 1);
    }
  }
}
