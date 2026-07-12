import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

export interface KartMesh {
  /** Root group; position/orientation follow the kart's world transform. */
  group: THREE.Group;
  /** Inner group used for cosmetic roll-into-turn (does not affect physics). */
  chassis: THREE.Group;
  /** All four wheel assemblies — spin them with `spinWheels`. */
  wheels: THREE.Object3D[];
  /** Front wheel yaw pivots — steer with `steerFrontWheels`. */
  frontPivots: THREE.Group[];
}

const WHEEL_RADIUS = 0.21;

/**
 * Stylized low-poly go-kart, fully procedural (no assets): floor pan, colored
 * body + nose wedge, sidepods, cockpit with helmeted driver, engine block with
 * exhausts, rear wing, four wheels (front pair steerable) and emissive
 * headlights. Shared by the local {@link Kart} and network-driven RemoteKart;
 * only the color differs.
 *
 * Everything fits inside the physics collider footprint (1.2 × 0.8 × 1.8,
 * local origin at the collider CENTER, so the ground plane is local y = -0.4)
 * — the visual silhouette must never exceed what the server collides.
 * Meshes flagged `userData.staticEmissive` keep their glow; the boost tint in
 * setStatus() must skip them.
 */
export function createKartMesh(color: number): KartMesh {
  const group = new THREE.Group();
  const chassis = new THREE.Group();
  const GROUND = -0.4;

  const base = new THREE.Color(color);
  const dark = new THREE.Color(0x23262b);
  const bodyMat = new THREE.MeshStandardMaterial({ color: base, metalness: 0.25, roughness: 0.45 });
  const darkMat = new THREE.MeshStandardMaterial({ color: dark, metalness: 0.3, roughness: 0.7 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x15161a, roughness: 0.95 });
  const hubMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc4, metalness: 0.7, roughness: 0.35 });

  const add = (mesh: THREE.Mesh, x: number, y: number, z: number): THREE.Mesh => {
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    chassis.add(mesh);
    return mesh;
  };

  // Floor pan
  add(new THREE.Mesh(new RoundedBoxGeometry(1.04, 0.12, 1.64, 2, 0.04), darkMat), 0, GROUND + 0.18, 0);

  // Main body + nose wedge (forward is -z)
  add(new THREE.Mesh(new RoundedBoxGeometry(0.84, 0.3, 1.0, 2, 0.06), bodyMat), 0, GROUND + 0.36, 0.08);
  const nose = new THREE.Mesh(makeWedgeGeometry(0.68, 0.3, 0.56), bodyMat);
  nose.position.set(0, GROUND + 0.2, -0.86); // wedge back face at z=-0.3, tip at -0.86
  nose.castShadow = true;
  chassis.add(nose);

  // Sidepods
  add(new THREE.Mesh(new RoundedBoxGeometry(0.16, 0.18, 0.85, 2, 0.04), bodyMat), 0.51, GROUND + 0.24, 0.12);
  add(new THREE.Mesh(new RoundedBoxGeometry(0.16, 0.18, 0.85, 2, 0.04), bodyMat), -0.51, GROUND + 0.24, 0.12);

  // Cockpit tub + tilted windshield
  add(new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.14, 0.5), darkMat), 0, GROUND + 0.52, 0.12);
  const shield = add(
    new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.22, 0.03),
      new THREE.MeshStandardMaterial({ color: 0x0e141c, metalness: 0.8, roughness: 0.15 }),
    ),
    0,
    GROUND + 0.62,
    -0.16,
  );
  shield.rotation.x = -0.5;

  // Driver: torso, helmet (kart color) and dark visor
  add(new THREE.Mesh(new RoundedBoxGeometry(0.3, 0.24, 0.22, 2, 0.05), darkMat), 0, GROUND + 0.66, 0.24);
  const helmetMat = new THREE.MeshStandardMaterial({
    color: base.clone().lerp(new THREE.Color(0xffffff), 0.45),
    metalness: 0.3,
    roughness: 0.3,
  });
  add(new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 10), helmetMat), 0, GROUND + 0.88, 0.24);
  const visor = add(
    new THREE.Mesh(
      new THREE.BoxGeometry(0.2, 0.08, 0.06),
      new THREE.MeshStandardMaterial({ color: 0x10141a, metalness: 0.8, roughness: 0.1 }),
    ),
    0,
    GROUND + 0.89,
    0.11,
  );
  visor.rotation.x = 0.1;

  // Engine block + exhaust pipes (emissive tips — flagged so boost tint skips them)
  add(new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.26, 0.3), darkMat), 0, GROUND + 0.42, 0.6);
  const exhaustGeo = new THREE.CylinderGeometry(0.045, 0.055, 0.22, 8);
  const exhaustMat = new THREE.MeshStandardMaterial({
    color: 0x3a3f47,
    metalness: 0.8,
    roughness: 0.4,
    emissive: 0xff5522,
    emissiveIntensity: 0.35,
  });
  for (const x of [-0.14, 0.14]) {
    const pipe = new THREE.Mesh(exhaustGeo, exhaustMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(x, GROUND + 0.38, 0.82);
    pipe.userData.staticEmissive = true;
    chassis.add(pipe);
  }

  // Rear wing
  add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.05), darkMat), 0.3, GROUND + 0.6, 0.76);
  add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.16, 0.05), darkMat), -0.3, GROUND + 0.6, 0.76);
  const wing = add(new THREE.Mesh(new RoundedBoxGeometry(0.8, 0.05, 0.24, 2, 0.02), bodyMat), 0, GROUND + 0.7, 0.76);
  wing.rotation.x = -0.12;

  // Headlights
  const lightMat = new THREE.MeshStandardMaterial({
    color: 0xfff2cc,
    emissive: 0xffe9a8,
    emissiveIntensity: 0.9,
  });
  for (const x of [-0.18, 0.18]) {
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.04), lightMat);
    lamp.position.set(x, GROUND + 0.24, -0.84);
    lamp.userData.staticEmissive = true;
    chassis.add(lamp);
  }

  // Wheels: front pair inside yaw pivots (cosmetic steering), rear pair fixed.
  const wheels: THREE.Object3D[] = [];
  const frontPivots: THREE.Group[] = [];
  const wheelGeo = new THREE.CylinderGeometry(WHEEL_RADIUS, WHEEL_RADIUS, 0.16, 14);
  const hubGeo = new THREE.CylinderGeometry(0.08, 0.08, 0.17, 8);
  const makeWheel = (): THREE.Group => {
    const spinner = new THREE.Group(); // rotates about local x as the tire rolls
    const tire = new THREE.Mesh(wheelGeo, tireMat);
    tire.rotation.z = Math.PI / 2; // cylinder axis -> x (axle)
    tire.castShadow = true;
    const hub = new THREE.Mesh(hubGeo, hubMat);
    hub.rotation.z = Math.PI / 2;
    spinner.add(tire, hub);
    wheels.push(spinner);
    return spinner;
  };
  const wheelY = GROUND + WHEEL_RADIUS;
  for (const [x, z, front] of [
    [0.52, -0.58, true],
    [-0.52, -0.58, true],
    [0.52, 0.62, false],
    [-0.52, 0.62, false],
  ] as const) {
    const spinner = makeWheel();
    if (front) {
      const pivot = new THREE.Group(); // yaws with steering input
      pivot.position.set(x, wheelY, z);
      pivot.add(spinner);
      frontPivots.push(pivot);
      chassis.add(pivot);
    } else {
      spinner.position.set(x, wheelY, z);
      chassis.add(spinner);
    }
  }

  group.add(chassis);
  return { group, chassis, wheels, frontPivots };
}

/** Roll all four tires for a kart moving at `forwardSpeed` (units/s, -z = fwd). */
export function spinWheels(kart: KartMesh, forwardSpeed: number, dt: number): void {
  const dRot = -(forwardSpeed * dt) / WHEEL_RADIUS; // rolling without slipping
  for (const w of kart.wheels) w.rotation.x += dRot;
}

/** Cosmetic front-wheel steering; `steering` in [-1, 1]. */
export function steerFrontWheels(kart: KartMesh, steering: number): void {
  for (const p of kart.frontPivots) p.rotation.y = -steering * 0.35;
}

/**
 * Triangular prism "wedge" — a box whose top face slopes down to the front
 * edge. Width `w` (x), height `h` (y, at the back), length `l` (z); origin at
 * the front tip, base on y=0, extending back to z=+l.
 */
function makeWedgeGeometry(w: number, h: number, l: number): THREE.BufferGeometry {
  const hw = w / 2;
  // prettier-ignore
  const v = [
    // bottom (y=0): front tip edge + back edge
    -hw, 0, 0,   hw, 0, 0,   hw, 0, l,   -hw, 0, l,
    // back top edge
    -hw, h, l,   hw, h, l,
  ];
  // prettier-ignore
  const idx = [
    0, 2, 1,  0, 3, 2,   // bottom
    3, 4, 5,  3, 5, 2,   // back face
    0, 1, 5,  0, 5, 4,   // sloped top
    0, 4, 3,             // left side
    1, 2, 5,             // right side
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}
