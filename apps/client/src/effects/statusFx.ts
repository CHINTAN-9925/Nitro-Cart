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
