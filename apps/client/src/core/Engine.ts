import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { FIXED_DT, MATCH_DURATION_S } from '@nitro-clash/shared';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { Kart } from '../ecs/Kart';
import { InputManager } from '../input/InputManager';
import { CameraController } from './CameraController';
import { ArenaLoader } from '../maps/ArenaLoader';
import { gameStore } from '../state/gameStore';

/**
 * Owns the render loop and orchestrates physics, driving, camera, arena and HUD
 * state. Uses a fixed-timestep accumulator so simulation is stable and
 * framerate-independent.
 */
export class Engine {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private clock = new THREE.Clock();

  private physics!: PhysicsWorld;
  private kart!: Kart;
  private input = new InputManager();
  private cameraCtl!: CameraController;
  private arena!: ArenaLoader;

  private accumulator = 0;
  private matchTime = MATCH_DURATION_S;
  private fpsSmoothed = 60;
  private storeTimer = 0;

  static async create(canvas: HTMLCanvasElement): Promise<Engine> {
    const engine = new Engine(canvas);
    await engine.init();
    return engine;
  }

  private constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1e26);
    this.scene.fog = new THREE.Fog(0x1a1e26, 40, 90);

    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
    this.camera.position.set(0, 15, 20);
    this.camera.lookAt(0, 0, 0);

    this.setupLighting();
    window.addEventListener('resize', () => this.handleResize());
  }

  private async init(): Promise<void> {
    this.physics = await PhysicsWorld.create();
    this.arena = ArenaLoader.load(this.physics.world, this.scene);

    const spawn = this.arena.getSpawn(0);
    this.kart = new Kart(this.physics.world, this.scene, spawn.position);
    // Face the kart per its spawn angle.
    const yaw = THREE.MathUtils.degToRad(spawn.angle);
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    this.kart.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);

    this.cameraCtl = new CameraController(this.camera, this.physics.world, RAPIER);
  }

  private setupLighting(): void {
    const ambient = new THREE.AmbientLight(0xffffff, 0.55);
    const dir = new THREE.DirectionalLight(0xffffff, 1.1);
    dir.position.set(20, 30, 15);
    dir.castShadow = true;
    dir.shadow.mapSize.set(2048, 2048);
    dir.shadow.camera.left = -40;
    dir.shadow.camera.right = 40;
    dir.shadow.camera.top = 40;
    dir.shadow.camera.bottom = -40;
    dir.shadow.camera.far = 100;
    this.scene.add(ambient, dir);
  }

  private handleResize(): void {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  start(): void {
    const loop = () => {
      requestAnimationFrame(loop);
      const delta = Math.min(this.clock.getDelta(), 0.1); // clamp huge frames
      this.update(delta);
      this.renderer.render(this.scene, this.camera);
    };
    loop();
  }

  private update(delta: number): void {
    // Poll once per frame; reuse across fixed substeps.
    const input = this.input.poll();

    this.accumulator += delta;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < 5) {
      this.kart.applyInput(input, FIXED_DT);
      this.physics.step();
      this.accumulator -= FIXED_DT;
      steps++;
    }

    this.kart.syncMesh();
    this.cameraCtl.update(this.kart.mesh, delta);

    // Match countdown.
    this.matchTime = Math.max(0, this.matchTime - delta);

    // FPS (smoothed).
    if (delta > 0) this.fpsSmoothed += ((1 / delta) - this.fpsSmoothed) * 0.1;

    // Throttle HUD store writes to ~10 Hz to avoid needless churn.
    this.storeTimer += delta;
    if (this.storeTimer >= 0.1) {
      this.storeTimer = 0;
      const st = gameStore.getState();
      st.setSpeed(this.kart.getSpeed());
      st.setFps(this.fpsSmoothed);
      st.setMatchTime(this.matchTime);
    }
  }

  /** Reposition the kart to a known pose (evaluation/debug aid). */
  resetKart(x: number, z: number, yaw: number): void {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, yaw, 0));
    this.kart.body.setTranslation({ x, y: 1, z }, true);
    this.kart.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.kart.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.kart.body.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
  }

  /** Read-only runtime snapshot used by the headless evaluation harness. */
  getDebugState(): EngineDebugState {
    const p = this.kart.body.translation();
    const fwd = this.kart.getForwardVector();
    return {
      kart: { x: p.x, y: p.y, z: p.z },
      speed: this.kart.getSpeed(),
      forwardSpeed: this.kart.getForwardSpeed(),
      heading: Math.atan2(fwd.x, -fwd.z), // yaw in radians
      camera: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
      fps: this.fpsSmoothed,
      matchTime: this.matchTime,
    };
  }
}

export interface EngineDebugState {
  kart: { x: number; y: number; z: number };
  speed: number;
  forwardSpeed: number;
  heading: number;
  camera: { x: number; y: number; z: number };
  fps: number;
  matchTime: number;
}
