import * as THREE from 'three';

/**
 * A translucent shield shell parented to a kart. Shared by the local Kart and
 * RemoteKart so the shield reads the same on everyone; toggled by the
 * STATUS_SHIELDED bit.
 */
export function makeShieldSphere(): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(1.4, 20, 20),
    new THREE.MeshStandardMaterial({
      color: 0x55ccff,
      transparent: true,
      opacity: 0.28,
      emissive: 0x2277cc,
      emissiveIntensity: 0.5,
      depthWrite: false,
    }),
  );
  mesh.position.y = 0.5;
  return mesh;
}

/** Per-tier heat flame palettes: orange → red-orange → blue-white plasma. */
const HEAT_FLAME_COLORS = [0xff8c2e, 0xff5522, 0x7df9ff];

/**
 * Killstreak heat flames parented to a kart: two exhaust tongues plus a tall
 * centre plume. Shared by Kart and RemoteKart (like the shield shell) and
 * driven by the status byte's heat tier via setHeatFlames — tier grows the
 * fire and shifts it from orange to blue-white plasma.
 */
export function makeHeatFlames(): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: HEAT_FLAME_COLORS[0],
    emissive: HEAT_FLAME_COLORS[0],
    emissiveIntensity: 1.4,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  });
  // Kart forward is -z, so the flames trail off the rear (+z), tipped back.
  for (const [x, s] of [
    [-0.35, 0.8],
    [0.35, 0.8],
    [0, 1.25],
  ] as const) {
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.7, 8), mat);
    flame.position.set(x, 0.45 + s * 0.1, 0.85);
    flame.rotation.x = -Math.PI / 5; // lean backward like real exhaust fire
    flame.scale.setScalar(s);
    group.add(flame);
  }
  group.visible = false;
  return group;
}

/** Apply a heat tier (0–3) to a flame group made by makeHeatFlames. */
export function setHeatFlames(group: THREE.Group, tier: number): void {
  group.visible = tier > 0;
  if (tier <= 0) return;
  const color = HEAT_FLAME_COLORS[Math.min(tier, 3) - 1];
  const scale = 0.8 + tier * 0.25; // T1 subtle → T3 roaring
  group.scale.setScalar(scale);
  // All flames share one material — set it once via the first child.
  const mat = (group.children[0] as THREE.Mesh).material as THREE.MeshStandardMaterial;
  mat.color.setHex(color);
  mat.emissive.setHex(color);
  mat.emissiveIntensity = 1.2 + tier * 0.3;
}

/**
 * Full-screen glitch veil shown to the LOCAL player while stunned (EMP). Pure
 * DOM so it sits over the canvas with no WebGL cost; the Engine toggles it.
 */
export function makeStunOverlay(): HTMLElement {
  const el = document.createElement('div');
  el.id = 'stun-overlay';
  el.style.cssText =
    'position:fixed;inset:0;pointer-events:none;z-index:20;display:none;' +
    'background:repeating-linear-gradient(0deg,rgba(120,180,255,0.10) 0px,' +
    'rgba(120,180,255,0.10) 2px,transparent 2px,transparent 4px);' +
    'mix-blend-mode:screen;animation:stunflicker 0.12s steps(2) infinite;';
  if (!document.getElementById('stun-keyframes')) {
    const style = document.createElement('style');
    style.id = 'stun-keyframes';
    style.textContent = '@keyframes stunflicker{0%{opacity:0.5}100%{opacity:0.9}}';
    document.head.append(style);
  }
  return el;
}
