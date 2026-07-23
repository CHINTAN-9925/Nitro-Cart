import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import {
  BOMB,
  COMBAT,
  HEAT,
  SIM_DT,
  MATCH_DURATION_S,
  MatchPhase,
  STATUS_BOOSTING,
  STATUS_DEAD,
  STATUS_NOVA_READY,
  STATUS_STUNNED,
  KART_PHYSICS,
  MAP_IDS,
  WeaponType,
  getMap,
  heatFromStatus,
  heatTier,
  selectTarget,
  yawFromRotation,
  type JoinInfo,
  type ObjectiveState,
  type KartMod,
  type TargetCandidate,
  type WireSnapshot,
} from '@nitro-clash/shared';
import { PhysicsWorld } from '../physics/PhysicsWorld';
import { Kart } from '../ecs/Kart';
import { RemoteKart } from '../ecs/RemoteKart';
import { InputManager } from '../input/InputManager';
import { CameraController } from './CameraController';
import { ArenaLoader } from '../maps/ArenaLoader';
import { gameStore, playerName, type ScoreRow } from '../state/gameStore';
import { NetworkClient } from '../networking/NetworkClient';
import { SnapshotBuffer } from '../networking/SnapshotBuffer';
import { PredictionManager } from '../networking/Prediction';
import { InterpolationManager } from '../networking/Interpolation';
import { PickupField } from '../ecs/Pickup';
import { WEAPON_COLORS } from '../ecs/weaponVisuals';
import { ProjectileField } from '../ecs/ProjectileField';
import { CombatFX } from '../effects/CombatFX';
import { LockReticle } from '../effects/LockReticle';
import { makeStunOverlay } from '../effects/statusFx';
import { NemesisMarker } from '../effects/NemesisMarker';
import { BombMarker } from '../effects/BombMarker';
import { showPickupToast } from '../ui/PickupToast';
import { showCallout } from '../ui/Callout';
import { WS_URL } from '../net/endpoints';

/** Identity + server the Engine connects to — supplied by matchmaking. */
export interface EngineOptions {
  wsUrl?: string;
  identity?: { accountId: string; displayName: string } | null;
  /** Arena to load offline (map id, e.g. 'reactor_core'). Online the server's
   *  map always wins — the join handshake announces it (JoinInfo.mapIdx). */
  map?: string;
}

/**
 * Owns the render loop and orchestrates physics, driving, camera, arena, HUD,
 * networking, and — in Phase 3 — combat: it renders server-owned projectiles,
 * pickups, and effects, funnels combat events into the HUD store, predicts the
 * local player's boost/stun, and reflects the authoritative match lifecycle.
 * Offline it degrades to single-player driving (Phase 1 behaviour).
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

  // Networking (multiplayer mode only).
  private network = new NetworkClient();
  private buffer = new SnapshotBuffer();
  private prediction = new PredictionManager();
  private interp = new InterpolationManager();
  private remotes = new Map<number, RemoteKart>();
  private multiplayer = false;
  private wsUrl = WS_URL;
  private mapId = 'scrapyard';
  private identity: { accountId: string; displayName: string } | null = null;
  private localNetId: number | null = null;
  private localId: string | null = null;
  private pendingSnapshot: WireSnapshot | null = null;
  private lastReconcileError = 0;

  // Combat / lifecycle.
  private pickups!: PickupField;
  private projectiles!: ProjectileField;
  private fx!: CombatFX;
  private lockReticle!: LockReticle;
  private stunOverlay = makeStunOverlay();
  private spectatorBanner = makeSpectatorBanner();
  private matchPhase: MatchPhase = MatchPhase.WAITING;
  private localStatus = 0;
  private localDead = false;

  // In-match loops (heat / nemesis / nova) — client-side celebration state.
  private myStreak = 0;
  private nemesisNetId: number | null = null;
  private nemesisMarker!: NemesisMarker;
  private novaWasReady = false;

  // Timebomb mode: who's "it" + fuse left (from the objective frame).
  private bombCarrierNetId: number | null = null;
  private bombFuseMs = 0;
  private bombMarker!: BombMarker;

  private accumulator = 0;
  private matchTime = MATCH_DURATION_S;
  private fpsSmoothed = 60;
  private storeTimer = 0;

  static async create(canvas: HTMLCanvasElement, opts?: EngineOptions): Promise<Engine> {
    const engine = new Engine(canvas);
    if (opts?.wsUrl) engine.wsUrl = opts.wsUrl;
    if (opts?.map) engine.mapId = opts.map;
    engine.identity = opts?.identity ?? null;
    await engine.init();
    return engine;
  }

  private constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Filmic tone mapping so bright emissive materials (pickups, boost trails)
    // roll off instead of blowing out to white glare on a real GPU.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x1a1e26);
    this.scene.fog = new THREE.Fog(0x1a1e26, 40, 90);

    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 1000);
    this.camera.position.set(0, 15, 20);
    this.camera.lookAt(0, 0, 0);

    this.setupLighting();
    document.body.append(this.stunOverlay, this.spectatorBanner);
    window.addEventListener('resize', () => this.handleResize());
  }

  /** Local wire id (for the HUD to mark "you"). */
  get myNetId(): number | null {
    return this.localNetId;
  }

  private async init(): Promise<void> {
    this.physics = await PhysicsWorld.create();

    // Connect BEFORE building the world: the join handshake carries the arena
    // this room simulates (JoinInfo.mapIdx), and the client must build exactly
    // that collision geometry or driving desyncs into rubber-banding. Offline
    // (or if the server never answers) we keep the menu/URL-requested map.
    const joined = await this.connectAndAwaitJoin();
    const serverMap = joined?.mapIdx !== undefined ? MAP_IDS[joined.mapIdx] : undefined;
    if (serverMap && serverMap !== this.mapId) {
      console.info(`[net] server arena is '${serverMap}' (requested '${this.mapId}') — loading server's`);
    }
    if (serverMap) this.mapId = serverMap;

    this.arena = ArenaLoader.load(this.physics.world, this.scene, getMap(this.mapId));
    this.fitShadowsToArena();

    // Sky + fog take the arena's theme so each map has its own atmosphere; fog
    // range scales with arena size so big maps aren't swallowed at the walls.
    const sky = new THREE.Color(this.arena.theme.sky);
    const reach = Math.max(...this.arena.map.size);
    this.scene.background = sky;
    this.scene.fog = new THREE.Fog(sky, Math.max(40, reach * 0.7), Math.max(90, reach * 1.6));

    const spawn = this.arena.getSpawn(0);
    const yaw = THREE.MathUtils.degToRad(spawn.angle);
    this.kart = new Kart(this.physics.world, this.scene, spawn.position, yaw);

    this.cameraCtl = new CameraController(this.camera, this.physics.world, RAPIER);

    this.pickups = new PickupField(this.scene, this.arena.map);
    this.projectiles = new ProjectileField(this.scene);
    this.fx = new CombatFX(this.scene);
    this.lockReticle = new LockReticle(this.scene);
    this.nemesisMarker = new NemesisMarker(this.scene);
    this.bombMarker = new BombMarker(this.scene);
    // Missile / singularity exhaust trail → combat FX puffs.
    this.projectiles.onTrail = (pos, color) => this.fx.spawnPuff(pos, color);

    // World exists — install the real message handlers, then replay anything
    // that arrived during the handshake window.
    this.installNetworkHandlers();
    if (joined) this.applyLocalJoin(joined);
    for (const info of this.earlyJoins) this.spawnRemote(info);
    this.earlyJoins = [];
  }

  /** Build the ws URL, appending backend identity so the server can report the
   *  match against a real account when the player is authenticated. */
  private connectUrl(): string {
    if (!this.identity) return this.wsUrl;
    const sep = this.wsUrl.includes('?') ? '&' : '?';
    const q = new URLSearchParams({ accountId: this.identity.accountId, name: this.identity.displayName });
    return `${this.wsUrl}${sep}${q.toString()}`;
  }

  /** Buffered non-local joins that arrive before the world is built. */
  private earlyJoins: JoinInfo[] = [];

  /**
   * Attempt to join the game server and wait for our own PlayerJoined — it
   * decides which arena to build. Falls back to offline single-player when no
   * server is reachable; returns null then (and on a handshake timeout, which
   * only guards a misbehaving server so the client can't hang on a black
   * screen). Until installNetworkHandlers() runs, every other message type is
   * a no-op: snapshots are continuous state, so dropping the handful received
   * during the handshake loses nothing.
   */
  private async connectAndAwaitJoin(): Promise<JoinInfo | null> {
    let you: (j: JoinInfo | null) => void = () => {};
    const youJoined = new Promise<JoinInfo | null>((r) => (you = r));
    this.network.onPlayerJoined = (info) => {
      if (info.isYou) you(info);
      else this.earlyJoins.push(info);
    };

    try {
      await this.network.connect(this.connectUrl());
      this.multiplayer = true;
      console.info(`[net] connected to ${this.wsUrl}`);
    } catch {
      this.multiplayer = false;
      this.matchPhase = MatchPhase.PLAYING; // offline: just drive
      gameStore.getState().setMatchPhase(MatchPhase.PLAYING);
      console.info('[net] no server — running offline single-player');
      this.showOfflineBanner();
      return null;
    }

    const timeout = new Promise<null>((r) => setTimeout(() => r(null), 5000));
    return Promise.race([youJoined, timeout]);
  }

  private applyLocalJoin(info: JoinInfo): void {
    this.localNetId = info.netId;
    this.localId = info.id;
    this.kart.body.setTranslation(info.spawn, true);
    this.kart.body.setRotation(quatFromYaw(info.yaw), true);
    this.kart.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.kart.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  private spawnRemote(info: JoinInfo): void {
    if (this.remotes.has(info.netId)) return;
    const rk = new RemoteKart(this.scene);
    rk.setState(info.spawn, info.yaw);
    this.remotes.set(info.netId, rk);
  }

  /** Wire up all server->client reactions. Requires the world (arena, kart,
   *  pickups, FX) to exist — see init() for the handshake ordering. */
  private installNetworkHandlers(): void {
    this.network.onPlayerJoined = (info) => {
      if (info.isYou) this.applyLocalJoin(info);
      else this.spawnRemote(info);
    };

    this.network.onPlayerLeft = (netId) => {
      this.remotes.get(netId)?.dispose();
      this.remotes.delete(netId);
      if (netId === this.nemesisNetId) {
        this.nemesisNetId = null;
        this.nemesisMarker.hide();
      }
    };

    this.network.onSnapshot = (snap) => {
      this.buffer.push(snap);
      this.pendingSnapshot = snap;
      this.consumeSnapshotForUI(snap);
    };

    // ---- Combat events ----
    this.network.onShotFired = (m) => {
      this.fx.spawnTracer(m.origin, m.end, m.didHit);
      const d = { x: m.end.x - m.origin.x, y: m.end.y - m.origin.y, z: m.end.z - m.origin.z };
      this.fx.spawnMuzzleFlash(m.origin, d);
      if (m.shooterNetId === this.localNetId) {
        this.kart.kick(0.35); // light hitscan recoil
        this.cameraCtl.addShake(0.03);
      }
    };

    this.network.onHitConfirm = (m) => {
      if (m.victimNetId === this.localNetId) {
        this.cameraCtl.addShake(Math.min(0.5, 0.06 + m.damage * 0.008));
      }
      const pos = this.kartPosition(m.victimNetId);
      if (pos) this.fx.spawnImpact(pos, 1.6);
    };

    this.network.onDeath = (m) => {
      const killer = m.killerNetId !== null ? playerName(m.killerNetId) : 'the arena';
      const victim = playerName(m.victimNetId);
      const own = m.killerNetId === this.localNetId;
      gameStore.getState().addKill(killer, victim, m.weapon, own);

      if (own) {
        // Victim's heat tier BEFORE they died (from the latest snapshot):
        // putting out a fire pays a bounty — celebrate it.
        const victimStatus =
          this.buffer.latest()?.players.find((p) => p.netId === m.victimNetId)?.status ?? 0;
        const bountyTier = heatFromStatus(victimStatus);

        const before = heatTier(this.myStreak);
        this.myStreak += 1;
        const after = heatTier(this.myStreak);
        if (after > before) {
          const names = ['ON FIRE', 'RAMPAGE', 'UNSTOPPABLE'];
          const colors = ['#ff9a3c', '#ff5522', '#7df9ff'];
          showCallout(names[after - 1], colors[after - 1]);
        }
        if (bountyTier > 0) showCallout(`BOUNTY CLAIMED +${bountyTier * HEAT.bountyPerTier}`, '#ffd24a');
        if (m.victimNetId === this.nemesisNetId) {
          showCallout('REVENGE!', '#ff3344');
          this.nemesisNetId = null;
          this.nemesisMarker.hide();
        }
      }

      if (m.victimNetId === this.localNetId) {
        this.myStreak = 0;
        // Whoever got you is now your nemesis — hunt them down.
        if (m.killerNetId !== null && m.killerNetId !== this.localNetId) {
          this.nemesisNetId = m.killerNetId;
        }
        this.localDead = true;
        gameStore.getState().setDeath(true, m.killerNetId !== null ? killer : '');
      }
    };

    // A Nitro Nova detonated somewhere — everyone sees the shockwave.
    this.network.onNova = (m) => {
      this.fx.spawnNovaRing(m.position);
      const kp = this.kart.body.translation();
      const dist = Math.hypot(m.position.x - kp.x, m.position.z - kp.z);
      this.cameraCtl.addShake(Math.max(0.08, 0.45 - dist * 0.015));
      if (m.netId === this.localNetId) showCallout('NITRO NOVA!', '#7df9ff');
    };

    this.network.onRespawn = (m) => {
      if (m.netId === this.localNetId) {
        this.localDead = false;
        this.kart.body.setTranslation(m.position, true);
        this.kart.body.setRotation(quatFromYaw(m.yaw), true);
        this.kart.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        this.kart.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
        this.prediction.reset();
        gameStore.getState().setDeath(false);
      }
    };

    this.network.onPickupCollected = (m) => {
      const pos = this.kartPosition(m.netId);
      // Burst in the collected weapon's signature color — same hue as the
      // crate icon and the HUD slot, so the grant reads instantly.
      if (pos) this.fx.spawnPuff(pos, WEAPON_COLORS[m.weapon]);
      if (m.netId === this.localNetId) showPickupToast(m.weapon);
    };

    this.network.onMatchState = (m) => {
      this.matchPhase = m.phase;
      this.matchTime = m.clockMs / 1000;
      gameStore.getState().setMatchPhase(m.phase);
      if (m.phase !== MatchPhase.ENDED) gameStore.getState().setResults(null);
    };

    this.network.onMatchEnd = (m) => gameStore.getState().setResults(m.results);

    // Phase 5: mode objective state (team scores, flags, hill, safe-zone, bomb).
    this.network.onObjective = (o) => {
      gameStore.getState().setObjective(o);
      if (o.mode === 'bomb') this.onBombObjective(o);
    };
  }

  /** Timebomb: track the carrier and shout the hand-offs that involve YOU. */
  private onBombObjective(o: ObjectiveState): void {
    const carrier = o.bomb && o.bomb.carrierNetId !== 255 ? o.bomb.carrierNetId : null;
    this.bombFuseMs = o.bomb?.fuseRemainingMs ?? 0;
    if (carrier === this.bombCarrierNetId) return;
    if (carrier === this.localNetId) showCallout("YOU'RE IT — PASS IT!", '#ff5522');
    else if (this.bombCarrierNetId === this.localNetId && carrier !== null) showCallout('BOMB PASSED', '#7dff9a');
    this.bombCarrierNetId = carrier;
  }

  /** Persistent banner so the player understands why there's no combat/pickups
   *  (the client fell back to offline driving because no server was reachable). */
  private showOfflineBanner(): void {
    if (document.getElementById('offline-banner')) return;
    const el = document.createElement('div');
    el.id = 'offline-banner';
    el.textContent = 'OFFLINE — no game server reachable · driving only (no combat or pickups)';
    el.style.cssText = [
      'position:fixed', 'top:0', 'left:0', 'right:0', 'z-index:9999',
      'padding:8px 12px', 'text-align:center',
      'font:600 13px/1.4 system-ui,sans-serif', 'letter-spacing:0.02em',
      'color:#ffdca8', 'background:rgba(120,40,20,0.92)',
      'border-bottom:1px solid rgba(255,180,120,0.4)', 'pointer-events:none',
    ].join(';');
    document.body.append(el);
  }

  private sun!: THREE.DirectionalLight;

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
    this.sun = dir;
  }

  /** Widen the sun's shadow frustum to the loaded arena so large maps keep
   *  shadows out to the walls (the default ±40 was tuned for 50u arenas). */
  private fitShadowsToArena(): void {
    const half = Math.max(...this.arena.map.size) * 0.62;
    const cam = this.sun.shadow.camera;
    cam.left = -half;
    cam.right = half;
    cam.top = half;
    cam.bottom = -half;
    cam.far = Math.max(100, half * 3);
    cam.updateProjectionMatrix();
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
    const canDrive =
      (!this.multiplayer || this.matchPhase === MatchPhase.PLAYING) && !this.localDead;

    // --- Fixed-step simulation while we're allowed to drive ---
    if (canDrive) {
      this.accumulator += delta;
      let steps = 0;
      const mod = this.localMod();
      while (this.accumulator >= SIM_DT && steps < 5) {
        const input = this.input.poll();
        this.kart.applyInput(input, SIM_DT, mod);
        this.physics.step();
        if (this.multiplayer) {
          this.prediction.recordInput(input, this.kart.body);
          this.network.sendInput(input);
        }
        this.accumulator -= SIM_DT;
        steps++;
      }
    } else {
      this.accumulator = 0; // frozen phases / dead: don't bank driving time
    }

    // --- Reconcile (playing) or follow authority verbatim (frozen/dead) ---
    if (this.multiplayer && this.pendingSnapshot && this.localNetId !== null) {
      const mine = this.pendingSnapshot.players.find((p) => p.netId === this.localNetId);
      if (mine) {
        if (canDrive) {
          this.lastReconcileError = this.prediction.reconcile(mine, this.kart.body, this.physics.world);
        } else {
          this.kart.body.setTranslation(mine.position, true);
          this.kart.body.setRotation(quatFromYaw(mine.yaw), true);
          this.kart.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
        }
      }
      this.pendingSnapshot = null;
    }

    // Render the local kart smoothly at 60 fps by extrapolating over the render
    // time not yet folded into a 30 Hz physics step. Frozen/dead: no leftover to
    // extrapolate (accumulator is zeroed above), so the kart snaps to authority.
    this.kart.updateVisuals(delta);
    this.kart.syncMesh(canDrive ? this.accumulator : 0);
    this.kart.setStatus(this.localStatus);

    if (this.multiplayer) this.updateRemotes();

    // --- Combat visuals ---
    this.updateLockReticle();
    this.lockReticle.update(delta);
    this.updateNemesisMarker(delta);
    this.updateBombMarker(delta);
    this.pickups.update(delta);
    this.projectiles.update(delta);
    this.fx.update(delta);
    this.cameraCtl.update(this.kart.mesh, delta);

    // Offline single-player keeps its own countdown (no server clock).
    if (!this.multiplayer) this.matchTime = Math.max(0, this.matchTime - delta);

    // FPS (smoothed).
    if (delta > 0) this.fpsSmoothed += (1 / delta - this.fpsSmoothed) * 0.1;

    // Throttle HUD store writes to ~10 Hz.
    this.storeTimer += delta;
    if (this.storeTimer >= 0.1) {
      this.storeTimer = 0;
      const st = gameStore.getState();
      st.setSpeed(this.kart.getSpeed());
      st.setFps(this.fpsSmoothed);
      st.setMatchTime(this.matchTime);
    }
  }

  /** Local movement modifier predicted from the latest known status byte —
   *  boost AND heat mirror the server's modFor exactly, so both stay
   *  reconcilable. */
  private localMod(): KartMod {
    const boost = this.localStatus & STATUS_BOOSTING ? KART_PHYSICS.boostMultiplier : 1;
    const heat = 1 + heatFromStatus(this.localStatus) * HEAT.speedBonusPerTier;
    return {
      speedMultiplier: boost * heat,
      disabled: (this.localStatus & STATUS_STUNNED) !== 0,
    };
  }

  private updateRemotes(): void {
    const transforms = this.interp.interpolate(this.buffer, performance.now());
    const latest = this.buffer.latest();
    const statusById = new Map(latest?.players.map((p) => [p.netId, p.status ?? 0]) ?? []);
    for (const [netId, tf] of transforms) {
      if (netId === this.localNetId) continue;
      let rk = this.remotes.get(netId);
      if (!rk) {
        rk = new RemoteKart(this.scene);
        this.remotes.set(netId, rk);
      }
      rk.setState(tf.position, tf.yaw);
      rk.setStatus(statusById.get(netId) ?? 0);
    }
  }

  /** Pull per-snapshot data the UI needs: local vitals, roster, status, pickups. */
  private consumeSnapshotForUI(snap: WireSnapshot): void {
    this.pickups.sync(snap.pickups);
    const { removed, spawned } = this.projectiles.sync(snap.projectiles);
    for (const pos of removed) this.fx.spawnImpact({ x: pos.x, y: pos.y, z: pos.z });
    for (const s of spawned) {
      if (s.type === WeaponType.MINE) {
        this.fx.spawnPuff(s.position, 0xff5533); // drop puff
        continue;
      }
      if (s.type === WeaponType.SINGULARITY) {
        // Violet burst both when the orb launches and when the vortex entity
        // appears at the collapse point (they're separate wire ids). Only the
        // launch — near the shooter — gets recoil/shake.
        this.fx.spawnPuff(s.position, 0xa970ff);
        const owner = this.kartPosition(s.ownerNetId);
        const nearOwner =
          owner && Math.hypot(s.position.x - owner.x, s.position.z - owner.z) < 3;
        if (nearOwner && s.ownerNetId === this.localNetId) {
          this.kart.kick(0.7);
          this.cameraCtl.addShake(0.06);
        }
        continue;
      }
      // Missile launch: flash along the initial flight direction + heavy
      // recoil/camera punch for the local shooter.
      const owner = this.kartPosition(s.ownerNetId);
      const dir = owner
        ? { x: s.position.x - owner.x, y: 0, z: s.position.z - owner.z }
        : { x: 0, y: 1, z: 0 };
      this.fx.spawnMuzzleFlash(s.position, dir);
      if (s.ownerNetId === this.localNetId) {
        this.kart.kick(1);
        this.cameraCtl.addShake(0.09);
      }
    }

    const rows: ScoreRow[] = [];
    for (const p of snap.players) {
      const isLocal = p.netId === this.localNetId;
      rows.push({
        netId: p.netId,
        name: playerName(p.netId),
        kills: p.score,
        deaths: p.deaths,
        score: p.score,
        isLocal,
      });
      if (isLocal) {
        this.localStatus = p.status ?? 0;
        this.syncLocalDeadFromStatus();
        this.stunOverlay.style.display = this.localStatus & STATUS_STUNNED ? 'block' : 'none';
        const st = gameStore.getState();
        st.setHealth(p.health);
        st.setWeapon(p.weapon, p.ammo);
        st.setScore(p.score);
        // Style meter + ultimate arming (celebrate the moment it fills).
        const novaReady = (this.localStatus & STATUS_NOVA_READY) !== 0;
        st.setStyle(p.style ?? 0, novaReady);
        if (novaReady && !this.novaWasReady) showCallout('NOVA READY — PRESS Q', '#7df9ff');
        this.novaWasReady = novaReady;
      }
    }
    gameStore.getState().setScoreboard(rows);
  }

  /**
   * Show the lock-on ring over the kart the local player's weapon would
   * auto-aim at right now. Mirrors the server: same shared `selectTarget`
   * scoring, same per-weapon cone, plus a client-side LOS ray so the ring
   * doesn't glow through walls the server would refuse to shoot through.
   */
  private updateLockReticle(): void {
    const weapon = gameStore.getState().weapon;
    const lockable =
      weapon === WeaponType.MISSILE || weapon === WeaponType.MACHINE_GUN || weapon === WeaponType.LASER;
    const snap = this.buffer.latest();
    if (!this.multiplayer || !lockable || this.localDead || !snap || this.matchPhase !== MatchPhase.PLAYING) {
      this.lockReticle.hide();
      return;
    }

    const fov = weapon === WeaponType.MISSILE ? COMBAT.autoAimFovRad : COMBAT.hitscanAssistFovRad;
    const range = weapon === WeaponType.MISSILE ? COMBAT.autoAimRange : COMBAT.hitscanRange;
    const myTeam = snap.players.find((p) => p.netId === this.localNetId)?.team ?? 0;

    const candidates: TargetCandidate[] = [];
    for (const p of snap.players) {
      if (p.netId === this.localNetId) continue;
      if ((p.status ?? 0) & STATUS_DEAD) continue;
      if (myTeam !== 0 && p.team === myTeam) continue;
      candidates.push({ netId: p.netId, x: p.position.x, z: p.position.z });
    }

    const kp = this.kart.body.translation();
    const shooter = { x: kp.x, z: kp.z, yaw: yawFromRotation(this.kart.body.rotation()) };
    const pick = selectTarget(shooter, candidates, fov, range, (netId) => {
      // LOS: reject candidates hidden behind static geometry.
      const c = candidates.find((cc) => cc.netId === netId);
      if (!c) return true;
      const dist = Math.hypot(c.x - kp.x, c.z - kp.z);
      if (dist < 1e-3) return true;
      const dir = { x: (c.x - kp.x) / dist, y: 0, z: (c.z - kp.z) / dist };
      const ray = new RAPIER.Ray({ x: kp.x, y: kp.y + 0.2, z: kp.z }, dir);
      const hit = this.physics.world.castRay(ray, dist - 0.6, true, undefined, undefined, undefined, this.kart.body);
      return hit !== null; // something solid before the target — no lock
    });

    const mesh = pick ? this.remotes.get(pick.netId)?.mesh : null;
    if (mesh) this.lockReticle.showAt(mesh.position);
    else this.lockReticle.hide();
  }

  /** Float the skull marker over the current nemesis (hidden while they're dead). */
  private updateNemesisMarker(delta: number): void {
    this.nemesisMarker.update(delta);
    const rk = this.nemesisNetId !== null ? this.remotes.get(this.nemesisNetId) : undefined;
    if (rk && rk.mesh.visible) this.nemesisMarker.showAt(rk.mesh.position);
    else this.nemesisMarker.hide();
  }

  /** Park the bomb over the current carrier — you included (that's the pressure). */
  private updateBombMarker(delta: number): void {
    this.bombMarker.update(delta);
    if (this.bombCarrierNetId === null) {
      this.bombMarker.hide();
      return;
    }
    const mesh =
      this.bombCarrierNetId === this.localNetId
        ? this.kart.mesh
        : this.remotes.get(this.bombCarrierNetId)?.mesh;
    if (mesh && mesh.visible) this.bombMarker.showAt(mesh.position, this.bombFuseMs, BOMB.fuseMs);
    else this.bombMarker.hide();
  }

  /**
   * Keep `localDead` in lockstep with the snapshot's authoritative STATUS_DEAD
   * bit. The Death/Respawn event stream normally drives it, but a client that
   * joins mid-match never gets those events — the server just spawns it dead as
   * a frozen "wait for next match" spectator. Without this sync the client kept
   * predicting drive inputs against a disabled server body and rubber-banded at
   * the spawn point forever. A banner explains the frozen kart; the death screen
   * (with killer name) still owns the UX for real eliminations.
   */
  private syncLocalDeadFromStatus(): void {
    const deadBit = (this.localStatus & STATUS_DEAD) !== 0;
    if (deadBit === this.localDead) return;
    this.localDead = deadBit;
    if (deadBit) {
      this.prediction.reset();
      if (!gameStore.getState().death.active) this.spectatorBanner.style.display = 'block';
    } else {
      this.spectatorBanner.style.display = 'none';
      gameStore.getState().setDeath(false);
    }
  }

  private kartPosition(netId: number): { x: number; y: number; z: number } | null {
    if (netId === this.localNetId) {
      const p = this.kart.body.translation();
      return { x: p.x, y: p.y, z: p.z };
    }
    const rk = this.remotes.get(netId);
    if (rk) return { x: rk.mesh.position.x, y: rk.mesh.position.y, z: rk.mesh.position.z };
    return null;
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
    const st = gameStore.getState();
    const mp = this.kart.mesh.position;
    return {
      mapId: this.mapId,
      kart: { x: p.x, y: p.y, z: p.z },
      // RENDERED position — smoothness must be judged here, not on the physics
      // body (the mesh is what the player sees; the body steps at 30 Hz).
      meshPos: { x: mp.x, y: mp.y, z: mp.z },
      speed: this.kart.getSpeed(),
      forwardSpeed: this.kart.getForwardSpeed(),
      heading: Math.atan2(fwd.x, -fwd.z),
      camera: { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
      fps: this.fpsSmoothed,
      matchTime: this.matchTime,
      net: {
        multiplayer: this.multiplayer,
        connected: this.network.connected,
        localNetId: this.localNetId,
        localId: this.localId,
        remoteCount: this.remotes.size,
        pendingInputs: this.prediction.pendingCount,
        reconcileError: this.lastReconcileError,
      },
      combat: {
        phase: this.matchPhase,
        health: st.health,
        weapon: st.weapon,
        ammo: st.ammo,
        score: st.score,
        dead: this.localDead,
        status: this.localStatus,
      },
    };
  }
}

function quatFromYaw(yaw: number): { x: number; y: number; z: number; w: number } {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/** Banner shown while the server holds the local player as a dead spectator
 *  (joined mid-match); hidden the moment the STATUS_DEAD bit clears. */
function makeSpectatorBanner(): HTMLDivElement {
  const el = document.createElement('div');
  el.textContent = 'MATCH IN PROGRESS — spectating · you join at the next round';
  el.style.cssText = [
    'position:fixed', 'top:0', 'left:0', 'right:0', 'z-index:9998', 'display:none',
    'padding:8px 12px', 'text-align:center',
    'font:600 13px/1.4 system-ui,sans-serif', 'letter-spacing:0.02em',
    'color:#cfe4ff', 'background:rgba(20,50,110,0.92)',
    'border-bottom:1px solid rgba(140,190,255,0.4)', 'pointer-events:none',
  ].join(';');
  return el;
}

export interface EngineDebugState {
  /** Arena actually loaded (server-announced when online). */
  mapId: string;
  kart: { x: number; y: number; z: number };
  meshPos: { x: number; y: number; z: number };
  speed: number;
  forwardSpeed: number;
  heading: number;
  camera: { x: number; y: number; z: number };
  fps: number;
  matchTime: number;
  net: {
    multiplayer: boolean;
    connected: boolean;
    localNetId: number | null;
    localId: string | null;
    remoteCount: number;
    pendingInputs: number;
    reconcileError: number;
  };
  combat: {
    phase: MatchPhase;
    health: number;
    weapon: string | null;
    ammo: number;
    score: number;
    dead: boolean;
    status: number;
  };
}
