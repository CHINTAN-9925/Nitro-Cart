import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import type { ArenaMap, MapBox, MapDecor, MapHazard, SpawnPoint, PickupSpawn, Vec3 } from '@nitro-clash/shared';
import { SCRAPYARD, buildStaticColliders } from '@nitro-clash/shared';

// Classic palette — used when a map ships no `theme` (or omits a field).
const DEFAULTS = {
  sky: '#1a1e26',
  ground: '#3a3f4b',
  grid: '#556070',
  wall: '#8a5a44',
  obstacle: '#5a7d9a',
  ramp: '#b08d57',
  accent: '#44ff88', // pickup markers
};

const HAZARD_COLORS = {
  dot: 0xff7722, // lava / danger-zone
  kill: 0x2299ff, // water / void
};

/** Map theme with every field resolved against the classic palette. */
export function resolveTheme(map: ArenaMap): Required<NonNullable<ArenaMap['theme']>> {
  return { ...DEFAULTS, ...map.theme };
}

function lighten(c: THREE.Color, amount: number): THREE.Color {
  return c.clone().lerp(new THREE.Color(0xffffff), amount);
}

function darken(c: THREE.Color, amount: number): THREE.Color {
  return c.clone().lerp(new THREE.Color(0x000000), amount);
}

/**
 * Builds arena geometry (Three meshes) and matching Rapier static colliders
 * purely from map JSON. Nothing about the map is hardcoded in the render loop.
 */
export class ArenaLoader {
  readonly map: ArenaMap;
  readonly theme: ReturnType<typeof resolveTheme>;
  readonly spawnPoints: SpawnPoint[];
  readonly pickupSpawns: PickupSpawn[];

  private constructor(map: ArenaMap) {
    this.map = map;
    this.theme = resolveTheme(map);
    this.spawnPoints = map.spawnPoints;
    this.pickupSpawns = map.pickupSpawns;
  }

  static load(world: RAPIER.World, scene: THREE.Scene, map: ArenaMap = SCRAPYARD): ArenaLoader {
    const loader = new ArenaLoader(map);
    // Physics colliders come from the SHARED builder so the client and server
    // agree on collision geometry exactly. The client only adds the visuals.
    buildStaticColliders(world, map);
    loader.buildGroundVisual(scene);
    for (const wall of map.walls) loader.buildWallVisual(scene, wall);
    for (const ob of map.obstacles) {
      if (ob.type === 'ramp') loader.buildRampVisual(scene, ob);
      else loader.buildBlockVisual(scene, ob);
    }
    // Pickup markers live in PickupField now: crate placement is randomized
    // server-side, so rings must follow the live crate state, not the map.
    for (const hz of map.hazards ?? []) loader.buildHazardVisual(scene, hz);
    for (const d of map.decor ?? []) loader.buildDecorVisual(scene, d);
    loader.buildAtmosphere(scene);
    return loader;
  }

  // ---- Scenery ----

  /** Deterministic 0..1 jitter from a decor position, so every client renders
   *  the same "random" rotations/tints without anything on the wire. */
  private static jitter(x: number, z: number, salt = 0): number {
    const v = Math.sin(x * 127.1 + z * 311.7 + salt * 74.7) * 43758.5453;
    return v - Math.floor(v);
  }

  /**
   * One scenery item. Solid kinds visually fill their shared cylinder collider
   * (what you see is what you hit); lamp/bush are soft dressing. Everything is
   * built from primitives — no assets to load — with deterministic per-item
   * rotation/height jitter so belts of trees don't look copy-pasted.
   */
  private buildDecorVisual(scene: THREE.Scene, d: MapDecor): void {
    const [x, z] = d.position;
    const s = d.scale ?? 1;
    const j = ArenaLoader.jitter(x, z);
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = j * Math.PI * 2;
    group.scale.setScalar(s * (0.9 + 0.2 * ArenaLoader.jitter(x, z, 1)));
    const accent = new THREE.Color(this.theme.accent);

    const std = (color: THREE.ColorRepresentation, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.85, ...opts });
    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, px: number, py: number, pz: number): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(px, py, pz);
      m.castShadow = true;
      group.add(m);
      return m;
    };

    switch (d.kind) {
      case 'tree': {
        // Broadleaf: tapered trunk + a clump of three canopy spheres.
        add(new THREE.CylinderGeometry(0.16, 0.26, 1.5, 7), std(0x6b4a32), 0, 0.75, 0);
        const leaf = std(new THREE.Color(0x3f7d4a).offsetHSL(0, 0, (j - 0.5) * 0.08));
        add(new THREE.SphereGeometry(0.95, 10, 8), leaf, 0, 2.1, 0);
        add(new THREE.SphereGeometry(0.65, 9, 7), leaf, 0.55, 1.75, 0.2);
        add(new THREE.SphereGeometry(0.6, 9, 7), leaf, -0.5, 1.85, -0.25);
        break;
      }
      case 'pine': {
        // Conifer: trunk + three stacked cones. Reads "forest" from any angle.
        add(new THREE.CylinderGeometry(0.14, 0.24, 1.2, 7), std(0x5a4030), 0, 0.6, 0);
        const nd = std(new THREE.Color(0x2d5a3d).offsetHSL(0, 0, (j - 0.5) * 0.06));
        add(new THREE.ConeGeometry(1.05, 1.5, 9), nd, 0, 1.55, 0);
        add(new THREE.ConeGeometry(0.8, 1.3, 9), nd, 0, 2.45, 0);
        add(new THREE.ConeGeometry(0.5, 1.1, 9), nd, 0, 3.25, 0);
        break;
      }
      case 'palm': {
        // Leaning trunk + a crown of flattened frond cones.
        const trunk = add(new THREE.CylinderGeometry(0.12, 0.2, 2.9, 7), std(0x8a6a48), 0.25, 1.45, 0);
        trunk.rotation.z = 0.18;
        const frond = std(0x4a8f52, { side: THREE.DoubleSide });
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2;
          const f = add(new THREE.ConeGeometry(0.22, 1.9, 4), frond, 0.5 + Math.cos(a) * 0.55, 2.85, Math.sin(a) * 0.55);
          f.scale.y = 0.45;
          f.scale.z = 0.25;
          f.rotation.set(Math.sin(a) * 1.25, 0, -Math.cos(a) * 1.25);
        }
        break;
      }
      case 'rock': {
        // Flattened icosahedron boulder + a pebble, tinted off the obstacle color.
        const rockMat = std(darken(new THREE.Color(this.theme.obstacle), 0.25).offsetHSL(0, -0.15, 0), { roughness: 1 });
        const boulder = add(new THREE.IcosahedronGeometry(0.95, 0), rockMat, 0, 0.55, 0);
        boulder.scale.set(1, 0.65 + j * 0.25, 0.85);
        boulder.rotation.set(j * 0.6, 0, j * 0.4);
        add(new THREE.IcosahedronGeometry(0.4, 0), rockMat, 0.8, 0.25, 0.35).scale.setScalar(0.8);
        break;
      }
      case 'crystal': {
        // A cluster of glowing accent shards.
        const mat = new THREE.MeshStandardMaterial({
          color: accent,
          emissive: accent,
          emissiveIntensity: 0.7,
          roughness: 0.3,
          transparent: true,
          opacity: 0.92,
        });
        const main = add(new THREE.OctahedronGeometry(0.55, 0), mat, 0, 1.1, 0);
        main.scale.y = 2.1;
        main.rotation.z = 0.12;
        const s1 = add(new THREE.OctahedronGeometry(0.3, 0), mat, 0.5, 0.5, 0.2);
        s1.scale.y = 1.7;
        s1.rotation.z = -0.35;
        const s2 = add(new THREE.OctahedronGeometry(0.22, 0), mat, -0.45, 0.4, -0.15);
        s2.scale.y = 1.6;
        s2.rotation.x = 0.3;
        break;
      }
      case 'lamp': {
        // Street lamp: dark pole, warm glowing head. No PointLight — emissive
        // only, so twenty lamps cost nothing.
        add(new THREE.CylinderGeometry(0.3, 0.4, 0.3, 8), std(0x2a2d33), 0, 0.15, 0);
        add(new THREE.CylinderGeometry(0.07, 0.1, 2.6, 7), std(0x33373f, { metalness: 0.5, roughness: 0.5 }), 0, 1.6, 0);
        add(
          new THREE.SphereGeometry(0.28, 10, 8),
          new THREE.MeshStandardMaterial({ color: 0xffe0b0, emissive: 0xffc884, emissiveIntensity: 1.6 }),
          0, 3.0, 0,
        );
        break;
      }
      case 'bush': {
        const leaf = std(new THREE.Color(0x40704a).offsetHSL(0, 0, (j - 0.5) * 0.1));
        add(new THREE.SphereGeometry(0.55, 8, 6), leaf, 0, 0.42, 0);
        add(new THREE.SphereGeometry(0.4, 8, 6), leaf, 0.45, 0.32, 0.1);
        add(new THREE.SphereGeometry(0.35, 8, 6), leaf, -0.4, 0.3, -0.12);
        break;
      }
      case 'pillar': {
        // Structural column in the wall palette with a lighter cap + accent stud.
        const col = new THREE.Color(this.theme.wall);
        add(new THREE.CylinderGeometry(0.55, 0.65, 3.7, 10), std(col, { roughness: 0.7 }), 0, 1.85, 0);
        add(new THREE.BoxGeometry(1.5, 0.25, 1.5), std(lighten(col, 0.25)), 0, 3.82, 0);
        add(
          new THREE.SphereGeometry(0.12, 8, 8),
          new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 1.1 }),
          0, 4.05, 0,
        );
        break;
      }
    }

    scene.add(group);
  }

  /**
   * Sky dressing: a star dome on dark-sky maps (fog-immune points on a far
   * hemisphere) and a soft hemisphere light tinted by the theme so shadowed
   * faces pick up sky color instead of going flat gray.
   */
  private buildAtmosphere(scene: THREE.Scene): void {
    const sky = new THREE.Color(this.theme.sky);
    const ground = new THREE.Color(this.theme.ground);
    // Strong enough that "night" themes stay moody but never crush to black.
    scene.add(new THREE.HemisphereLight(lighten(sky, 0.45), lighten(ground, 0.1), 0.9));

    // Luma test: only genuinely dark skies get stars.
    const luma = 0.2126 * sky.r + 0.7152 * sky.g + 0.0722 * sky.b;
    if (luma > 0.16) return;

    const reach = Math.max(...this.map.size);
    const radius = reach * 1.35;
    const count = 420;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      // Uniform-ish points on the upper hemisphere, kept above the fog line.
      const u = ArenaLoader.jitter(i * 1.7, i * 3.1);
      const v = ArenaLoader.jitter(i * 2.3, i * 5.9, 7);
      const theta = u * Math.PI * 2;
      const phi = Math.acos(0.15 + 0.85 * v); // avoid the horizon band
      positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
      positions[i * 3 + 1] = radius * Math.cos(phi);
      positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: lighten(new THREE.Color(this.theme.accent), 0.65),
      size: 1.6,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    });
    mat.fog = false; // stars must not be swallowed by distance fog
    scene.add(new THREE.Points(geo, mat));
  }

  /**
   * Danger-tinted, semi-transparent volume marking a hazard. Purely visual — the
   * server applies the actual damage/kill authoritatively (`hazardAt`), so there
   * is no collider here.
   */
  private buildHazardVisual(scene: THREE.Scene, hz: MapHazard): void {
    const [px, py, pz] = hz.position;
    const [sx, sy, sz] = hz.size;
    const color = HAZARD_COLORS[hz.kind];
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(sx, Math.max(sy, 0.2), sz),
      new THREE.MeshStandardMaterial({
        color,
        emissive: color,
        emissiveIntensity: 0.4,
        transparent: true,
        opacity: 0.5,
      }),
    );
    mesh.position.set(px, py, pz);
    scene.add(mesh);
  }

  private buildGroundVisual(scene: THREE.Scene): void {
    const [w, h] = this.map.size;
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshStandardMaterial({ color: this.theme.ground, roughness: 0.95 });
    const ground = new THREE.Mesh(geo, mat);
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    // Grid for spatial reference. Minor lines sit at half the major color's
    // brightness so any themed grid reads as texture, not clutter.
    const major = new THREE.Color(this.theme.grid);
    const minor = major.clone().multiplyScalar(0.45);
    const grid = new THREE.GridHelper(Math.max(w, h), Math.max(w, h) / 2, major, minor);
    grid.position.y = 0.02;
    scene.add(grid);
  }

  /**
   * Perimeter wall: body panel + a lighter cap rail along the top, so walls
   * read as built structures instead of extruded slabs. The visual silhouette
   * stays identical to the (shared, server-matched) box collider.
   */
  private buildWallVisual(scene: THREE.Scene, box: MapBox): void {
    const [px, py, pz] = box.position;
    const [sx, sy, sz] = box.size;
    const color = new THREE.Color(this.theme.wall);

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(sx, sy, sz),
      new THREE.MeshStandardMaterial({ color, roughness: 0.85 }),
    );
    body.position.set(px, py, pz);
    body.castShadow = true;
    body.receiveShadow = true;

    // Cap rail sits ON TOP of the body and overhangs it slightly. It must not
    // share any face plane with the body — a same-size cap flush with the top
    // z-fights (co-planar faces), which reads as a glittering wall edge
    // whenever the camera moves.
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(sx + 0.08, 0.14, sz + 0.08),
      new THREE.MeshStandardMaterial({ color: lighten(color, 0.3), roughness: 0.6 }),
    );
    cap.position.set(px, py + sy / 2 + 0.07, pz);

    scene.add(body, cap);
  }

  /**
   * Obstacle block. Tall pieces (≥3.5u) become "towers": body + glowing accent
   * band + roof antenna with a beacon. Everything else becomes a beveled crate
   * with accent edge lines and a darker top panel. Decoration stays within a
   * few cm of the collider box so what you see is what you hit.
   */
  private buildBlockVisual(scene: THREE.Scene, box: MapBox): void {
    const [px, py, pz] = box.position;
    const [sx, sy, sz] = box.size;
    const color = new THREE.Color(this.theme.obstacle);
    const accent = new THREE.Color(this.theme.accent);

    if (sy >= 3.5) {
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(sx, sy, sz),
        new THREE.MeshStandardMaterial({ color, roughness: 0.7, metalness: 0.15 }),
      );
      body.position.set(px, py, pz);
      body.castShadow = true;
      body.receiveShadow = true;

      const band = new THREE.Mesh(
        new THREE.BoxGeometry(sx + 0.04, 0.28, sz + 0.04),
        new THREE.MeshStandardMaterial({
          color: accent,
          emissive: accent,
          emissiveIntensity: 0.55,
        }),
      );
      band.position.set(px, py + sy * 0.24, pz);

      const roof = new THREE.Mesh(
        new THREE.BoxGeometry(sx * 0.86, 0.12, sz * 0.86),
        new THREE.MeshStandardMaterial({ color: lighten(color, 0.25), roughness: 0.6 }),
      );
      roof.position.set(px, py + sy / 2 + 0.06, pz);

      const mast = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.05, 1.1, 6),
        new THREE.MeshStandardMaterial({ color: 0x30363f, roughness: 0.6, metalness: 0.4 }),
      );
      mast.position.set(px + sx * 0.25, py + sy / 2 + 0.55, pz - sz * 0.25);
      const beacon = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 8, 8),
        new THREE.MeshStandardMaterial({ color: accent, emissive: accent, emissiveIntensity: 1.2 }),
      );
      beacon.position.set(px + sx * 0.25, py + sy / 2 + 1.12, pz - sz * 0.25);

      scene.add(body, band, roof, mast, beacon);
      return;
    }

    // Crate: beveled box + accent edge wireframe + inset top panel.
    const bevel = Math.min(0.09, Math.min(sx, sy, sz) * 0.12);
    const crate = new THREE.Mesh(
      new RoundedBoxGeometry(sx, sy, sz, 2, bevel),
      new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.1 }),
    );
    crate.position.set(px, py, pz);
    crate.castShadow = true;
    crate.receiveShadow = true;

    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(sx * 0.995, sy * 0.995, sz * 0.995)),
      new THREE.LineBasicMaterial({ color: lighten(color, 0.5), transparent: true, opacity: 0.4 }),
    );
    edges.position.set(px, py, pz);

    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(sx * 0.68, 0.05, sz * 0.68),
      new THREE.MeshStandardMaterial({ color: darken(color, 0.3), roughness: 0.9 }),
    );
    panel.position.set(px, py + sy / 2, pz);

    scene.add(crate, edges, panel);
  }

  /**
   * Ramp: the same rotated box the collider uses (so the drive surface matches
   * physics exactly), plus emissive chevron stripes riding the top face to make
   * "this launches you" readable at a glance.
   */
  private buildRampVisual(scene: THREE.Scene, box: MapBox): void {
    const [px, py, pz] = box.position;
    const [sx, sy, sz] = box.size;
    const color = new THREE.Color(this.theme.ramp);

    const group = new THREE.Group();
    group.position.set(px, py, pz);
    if (box.angle) group.quaternion.setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(box.angle), 0, 0));

    const body = new THREE.Mesh(
      new THREE.BoxGeometry(sx, sy, sz),
      new THREE.MeshStandardMaterial({ color, roughness: 0.65, metalness: 0.2 }),
    );
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    const stripeMat = new THREE.MeshStandardMaterial({
      color: lighten(color, 0.45),
      emissive: lighten(color, 0.45),
      emissiveIntensity: 0.5,
    });
    for (const t of [-0.28, 0, 0.28]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(sx * 0.6, 0.05, 0.32), stripeMat);
      stripe.position.set(0, sy / 2, sz * t);
      group.add(stripe);
    }

    scene.add(group);
  }

  /** First spawn point as a Vec3 (kart starts slightly above ground). */
  getSpawn(index = 0): { position: Vec3; angle: number } {
    const s = this.spawnPoints[index % this.spawnPoints.length];
    return { position: { x: s.x, y: 1, z: s.z }, angle: s.angle };
  }
}
