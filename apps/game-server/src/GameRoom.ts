import { randomUUID } from 'node:crypto';
import RAPIER from '@dimforge/rapier3d-compat';
import type { WebSocket } from 'ws';
import {
  COMBAT,
  HEAT,
  KART_PHYSICS,
  MAX_PLAYERS,
  MAX_PROJECTILES,
  MatchPhase,
  NOVA,
  RESPAWN_MS,
  REVENGE_BONUS,
  SIM_DT,
  STYLE,
  SNAPSHOT_EVERY_TICKS,
  STATUS_BOOSTING,
  STATUS_DEAD,
  STATUS_HEAT_SHIFT,
  STATUS_NOVA_READY,
  STATUS_SHIELDED,
  STATUS_STUNNED,
  WEAPON_STATS,
  WeaponType,
  applyKartInput,
  buildStaticColliders,
  createKartBody,
  decodeInput,
  encodeDeath,
  encodeHitConfirm,
  encodeMatchEnd,
  encodeMatchState,
  encodeNova,
  encodeObjective,
  encodePickupCollected,
  encodePlayerJoined,
  encodePlayerLeft,
  encodeRespawn,
  encodeShotFired,
  encodeSnapshot,
  directionTo,
  forwardFromRotation,
  getMap,
  heatTier,
  MAP_IDS,
  hazardAt,
  isGameModeId,
  readTag,
  selectTarget,
  yawFromRotation,
  MsgTag,
  type TargetCandidate,
  type ArenaMap,
  type GameModeId,
  type KartMod,
  type MatchResultEntry,
  type PlayerInput,
  type Vec3,
  type WirePlayer,
  type WireProjectile,
  type WireSnapshot,
} from '@nitro-clash/shared';
import type { ServerPlayer } from './ServerPlayer';
import { Projectile } from './Projectile';
import { PickupManager } from './PickupManager';
import { MatchController } from './MatchController';
import { buildReport, reportMatch } from './MatchReporter';
import { createMode, type GameMode, type ModeContext } from './modes';

const MAX_QUEUED_INPUTS = 5; // flood cap: never let a client grow our memory
const LATENCY_MS = Number(process.env.NITRO_LAT_MS ?? 0); // eval: artificial RTT

/** Resolve the room's mode/map from explicit options or env (dev/eval), default FFA/scrapyard. */
function resolveModeId(id?: string): GameModeId {
  const v = id ?? process.env.NITRO_MODE ?? 'ffa';
  return isGameModeId(v) ? v : 'ffa';
}

interface Mine {
  id: number;
  ownerNetId: number;
  position: Vec3;
  armAt: number; // ms epoch when it becomes live
  expireAt: number;
}

/** A collapsed singularity orb: a stationary gravity well that pulses karts
 *  inward (see COMBAT.vortex*) until it evaporates. No Rapier body — pure
 *  proximity logic each tick, same pattern as mines. */
interface Vortex {
  id: number;
  ownerNetId: number;
  position: Vec3;
  expireAt: number;
  nextPulseAt: number;
}

/**
 * A single authoritative match. Owns the Rapier world, drives the shared kart
 * step, and the entire combat model: weapon pickups, projectile and hitscan
 * weapons, health/damage/knockback, death/respawn, and the match lifecycle.
 * Phase 5: mode-specific rules (teams, objectives, scoring, win condition) are
 * delegated to a `GameMode`, and map hazards are applied here authoritatively.
 * Every gameplay outcome is decided HERE; clients render.
 */
export class GameRoom {
  private readonly world: RAPIER.World;
  private readonly events: RAPIER.EventQueue;
  private readonly players = new Map<WebSocket, ServerPlayer>();
  private readonly colliderToPlayer = new Map<number, ServerPlayer>();
  private readonly colliderToProjectile = new Map<number, Projectile>();
  private readonly projectiles = new Map<number, Projectile>();
  private mines: Mine[] = [];
  private vortices: Vortex[] = [];
  private readonly map: ArenaMap;
  private readonly mapId: string;
  private readonly mapIdx: number;
  /** Party rooms: late joiners drop straight into a live match (no spectating). */
  private readonly joinAnytime: boolean;
  /** Actual match length (host-chosen for parties, mode default otherwise). */
  private readonly durationS: number;
  private readonly mode: GameMode;
  private readonly ranked: boolean;
  private readonly ctx: ModeContext;
  private readonly pickups: PickupManager;
  private readonly match: MatchController;
  private readonly freeNetIds: number[];
  private joinCounter = 0;
  private tickCount = 0;
  /** Last 1 Hz match-clock rebroadcast (clients freeze their HUD timer otherwise). */
  private lastClockSyncAt = 0;
  private nextEntityId = 1;
  private lastSnapshotBytes = 0;
  /** Wall-clock epoch the PLAYING phase began (drives mode elapsed time). */
  private playingStartAt = 0;
  /** Stable id for the current match, used when reporting results to the API. */
  private matchId = randomUUID();

  constructor(
    opts: { mode?: string; map?: string; ranked?: boolean; joinAnytime?: boolean; durationS?: number } = {},
  ) {
    this.joinAnytime = opts.joinAnytime ?? false;
    this.mapId = (opts.map ?? process.env.NITRO_MAP ?? 'scrapyard').toLowerCase();
    this.map = getMap(this.mapId);
    this.mapIdx = MAP_IDS.indexOf(this.mapId);
    this.mode = createMode(resolveModeId(opts.mode));
    this.ranked = opts.ranked ?? process.env.NITRO_RANKED === '1';

    this.world = new RAPIER.World(new RAPIER.Vector3(0, -9.81, 0));
    this.world.integrationParameters.dt = SIM_DT;
    this.events = new RAPIER.EventQueue(true);
    buildStaticColliders(this.world, this.map);
    this.pickups = new PickupManager(this.map);
    // Party hosts can pick the match length; modes keep their default otherwise.
    this.durationS = opts.durationS ?? this.mode.config.durationS;
    this.match = new MatchController(undefined, undefined, this.durationS * 1000);
    this.freeNetIds = Array.from({ length: MAX_PLAYERS }, (_, i) => MAX_PLAYERS - 1 - i);
    this.ctx = this.makeContext();
  }

  /** The read/mutate surface handed to the active GameMode. */
  private makeContext(): ModeContext {
    return {
      map: this.map,
      players: () => this.players.values(),
      playerByNetId: (netId) => {
        for (const p of this.players.values()) if (p.netId === netId) return p;
        return undefined;
      },
      matchElapsedMs: (now) => (this.playingStartAt === 0 ? 0 : Math.max(0, now - this.playingStartAt)),
      damage: (victim, amount, now) => this.applyEnvironmentalDamage(victim, amount, now),
      eliminate: (victim, now, weapon) => this.handleDeath(victim, null, now, weapon ?? null),
    };
  }

  get playerCount(): number {
    return this.players.size;
  }

  /** Arena id this room simulates (party lookups / diagnostics). */
  get arenaId(): string {
    return this.mapId;
  }

  /** Release the Rapier WASM world when a party room is torn down — worlds are
   *  wasm-heap allocations the JS GC never reclaims. The room must not be
   *  ticked afterwards. */
  dispose(): void {
    for (const p of this.players.values()) {
      try {
        p.socket.close();
      } catch {
        /* already gone */
      }
    }
    this.players.clear();
    this.events.free();
    this.world.free();
  }

  get lastSnapshotSize(): number {
    return this.lastSnapshotBytes;
  }

  /** Netcode diagnostics for the [stats] log: per-player input-feed health. */
  inputFeedStats(): string {
    const parts: string[] = [];
    for (const p of this.players.values()) {
      parts.push(`net${p.netId}: fresh=${p.dbgFreshTicks} starved=${p.dbgStarvedTicks} q=${p.inputQueue.length}`);
    }
    return parts.join(' | ');
  }

  // ---- Connection lifecycle ----

  addPlayer(
    socket: WebSocket,
    identity?: { accountId?: string; displayName?: string; isBot?: boolean },
  ): void {
    if (this.players.size >= MAX_PLAYERS) {
      socket.close(1013, 'server full');
      return;
    }

    const netId = this.freeNetIds.pop()!;
    const spawn = this.map.spawnPoints[this.joinCounter++ % this.map.spawnPoints.length];
    const yaw = (spawn.angle * Math.PI) / 180;
    const spawnPos = { x: spawn.x, y: 1, z: spawn.z };
    const body = createKartBody(this.world, spawnPos, yaw);

    const player: ServerPlayer = {
      id: randomUUID(),
      netId,
      accountId: identity?.accountId,
      displayName: identity?.displayName,
      isBot: identity?.isBot,
      socket,
      body,
      active: true,
      inputQueue: [],
      lastInputSeq: 0,
      lastInput: null,
      health: 100,
      weapon: null,
      ammo: 0,
      score: 0,
      kills: 0,
      bonusScore: 0,
      deaths: 0,
      team: 0,
      dead: false,
      respawnAt: 0,
      lastFireTime: 0,
      firePressed: false,
      shieldExpiry: 0,
      shieldHits: 0,
      boostExpiry: 0,
      disabledUntil: 0,
      ramCooldown: new Map(),
      streak: 0,
      lastKilledBy: null,
      style: 0,
      airborneSince: 0,
      ultPressed: false,
      dbgStarvedTicks: 0,
      dbgFreshTicks: 0,
    };
    // Team assignment (mode-driven; TEAM_NONE for FFA). Counts existing players,
    // so it must run before the new player is added to the room map.
    player.team = this.mode.assignTeam(this.ctx, player);
    // Late join: anyone arriving after the lobby (COUNTDOWN/PLAYING/ENDED) waits
    // out the current match as a frozen spectator and enters at the next reset.
    // Dev/test override (NITRO_JOIN_ANYTIME=1): drop straight into an in-progress
    // match instead of spectating, so a single tab (or a reload) can drive right
    // away. Default behavior is unchanged, so the eval suite is unaffected.
    const joinAnytime =
      (this.joinAnytime || process.env.NITRO_JOIN_ANYTIME === '1') &&
      this.match.phase === MatchPhase.PLAYING;
    if (this.match.phase !== MatchPhase.WAITING && !joinAnytime) {
      player.dead = true;
      player.respawnAt = Number.POSITIVE_INFINITY; // never respawns mid-match
      body.setEnabled(false);
    }

    this.players.set(socket, player);
    this.colliderToPlayer.set(body.collider(0).handle, player);

    // Tell the joiner who they are (including which arena this room runs — the
    // client builds its collision world from this), plus the current match phase.
    send(
      socket,
      encodePlayerJoined({ netId, isYou: true, spawn: spawnPos, yaw, id: player.id, mapIdx: this.mapIdx }),
    );
    send(socket, encodeMatchState({ phase: this.match.phase, clockMs: this.match.clockMs(Date.now()) }));
    for (const other of this.players.values()) {
      if (other === player) continue;
      const op = other.body.translation();
      send(
        socket,
        encodePlayerJoined({
          netId: other.netId,
          isYou: false,
          spawn: { x: op.x, y: op.y, z: op.z },
          yaw: yawFromRotation(other.body.rotation()),
          id: other.id,
        }),
      );
    }
    this.broadcast(
      encodePlayerJoined({ netId, isYou: false, spawn: spawnPos, yaw, id: player.id }),
      socket,
    );

    console.log(`[room] +player ${player.id.slice(0, 8)} net=${netId} (${this.players.size} online)`);
  }

  removePlayer(socket: WebSocket): void {
    const player = this.players.get(socket);
    if (!player) return;
    player.active = false;
    this.colliderToPlayer.delete(player.body.collider(0).handle);
    this.world.removeRigidBody(player.body);
    this.players.delete(socket);
    this.freeNetIds.push(player.netId);
    this.broadcast(encodePlayerLeft(player.netId));
    console.log(`[room] -player ${player.id.slice(0, 8)} net=${player.netId} (${this.players.size} online)`);
  }

  handleMessage(socket: WebSocket, data: ArrayBuffer): void {
    const player = this.players.get(socket);
    if (!player) return;
    if (readTag(data) !== MsgTag.Input) return;

    const input = decodeInput(data);
    if (LATENCY_MS > 0) {
      setTimeout(() => {
        if (player.active) this.enqueueInput(player, input);
      }, LATENCY_MS);
    } else {
      this.enqueueInput(player, input);
    }
  }

  private enqueueInput(player: ServerPlayer, input: PlayerInput): void {
    player.inputQueue.push(input);
    if (player.inputQueue.length > MAX_QUEUED_INPUTS) player.inputQueue.shift();
  }

  // ---- Authoritative tick ----

  tick(): void {
    this.tickCount++;
    const now = Date.now();

    // 1. Match FSM.
    const transition = this.match.update(now, this.players.size);
    if (transition.ended) this.endMatch(now);
    if (transition.cleaned) this.resetForNextMatch();
    if (transition.changed) {
      if (this.match.phase === MatchPhase.PLAYING) this.playingStartAt = now;
      this.broadcast(encodeMatchState({ phase: this.match.phase, clockMs: this.match.clockMs(now) }));
      this.lastClockSyncAt = now;
    } else if (now - this.lastClockSyncAt >= 1000) {
      // Clients only learn the match clock from MatchState frames (the HUD
      // timer has no local countdown online) — keep it ticking at 1 Hz.
      this.broadcast(encodeMatchState({ phase: this.match.phase, clockMs: this.match.clockMs(now) }));
      this.lastClockSyncAt = now;
    }

    const playing = this.match.isPlaying;

    // 2. Respawns + pickup re-arm.
    if (playing) {
      this.processRespawns(now);
      this.pickups.update(now);
    }

    // 3. Drive karts (or freeze them outside PLAYING) and process fire intent.
    for (const player of this.players.values()) {
      const fresh = player.inputQueue.shift();
      const input = fresh ?? player.lastInput;
      if (fresh) player.dbgFreshTicks++;
      else if (input) player.dbgStarvedTicks++;
      if (input) {
        player.lastInputSeq = Math.max(player.lastInputSeq, input.seq);
        player.lastInput = input;
      }

      if (!playing || player.dead) {
        this.freezeKart(player);
        continue;
      }
      if (input) {
        applyKartInput(player.body, input, SIM_DT, this.modFor(player, now));
        this.handleFire(player, input, now);
        this.handleUlt(player, input, now);
      }
      this.trackAirtime(player, now);
      // Practice bots never take crates — they'd starve the human of weapons.
      const grant = player.isBot ? null : this.pickups.collectFor(player, now);
      if (grant) {
        player.weapon = grant.weapon;
        player.ammo = WEAPON_STATS[grant.weapon].ammo;
        this.broadcast(
          encodePickupCollected({ pickupId: grant.pickupId, netId: player.netId, weapon: grant.weapon }),
        );
      }
    }

    // 4. Boost ram + mine triggers + map hazards + mode objective logic.
    if (playing) {
      this.processBoostRams(now);
      this.processMines(now);
      this.processVortices(now);
      this.processHazards(now);
      this.mode.onTick(this.ctx, now);
      // Mode win condition → end the match early (once).
      if (this.mode.isMatchOver(this.ctx, now) && this.match.forceEnd(now)) {
        this.endMatch(now);
        this.broadcast(encodeMatchState({ phase: this.match.phase, clockMs: this.match.clockMs(now) }));
      }
    }

    // 5. Steer homing missiles, then step physics and resolve collisions.
    if (playing) this.updateHoming();
    this.world.step(this.events);
    this.resolveProjectileCollisions(now); // geometry hits via collision events
    this.resolveProjectileKartHits(now); // kart hits via proximity (CCD-proof)
    this.expireProjectiles(now);

    // 6. Snapshot + objective state at the snapshot rate.
    if (this.tickCount % SNAPSHOT_EVERY_TICKS === 0) {
      this.broadcastSnapshot(now);
      if (this.match.isPlaying) {
        const obj = this.mode.objectiveWire(this.ctx, now);
        if (obj) this.broadcast(encodeObjective(obj));
      }
    }
  }

  /** Compute + broadcast final results and report them (once, on match end). */
  private endMatch(now: number): void {
    void now;
    const results = this.mode.results(this.ctx);
    this.broadcast(encodeMatchEnd({ results }));
    this.reportMatchResults(results); // fire-and-forget persistence (guarded)
  }

  /** Apply environmental damage/kills (map hazards) authoritatively each tick. */
  private processHazards(now: number): void {
    if (!this.map.hazards?.length) return;
    for (const player of this.players.values()) {
      if (player.dead) continue;
      const p = player.body.translation();
      const hz = hazardAt(this.map, p.x, p.y, p.z);
      if (!hz) continue;
      if (hz.kind === 'kill') this.handleDeath(player, null, now);
      else this.applyEnvironmentalDamage(player, (hz.dps ?? 0) * SIM_DT, now);
    }
  }

  /** Health-only damage with no knockback/stun — for hazards and zone DoT. */
  private applyEnvironmentalDamage(victim: ServerPlayer, amount: number, now: number): void {
    if (victim.dead || amount <= 0) return;
    victim.health -= amount;
    if (victim.health <= 0) this.handleDeath(victim, null, now);
  }

  /** Movement modifier for the shared step (boost speed, heat bonus, stun coast).
   *  The client mirrors this exactly from the snapshot status bits
   *  (Engine.localMod), so heat speed stays reconcilable like boost. */
  private modFor(player: ServerPlayer, now: number): KartMod {
    const boost = now < player.boostExpiry ? KART_PHYSICS.boostMultiplier : 1;
    const heat = 1 + heatTier(player.streak) * HEAT.speedBonusPerTier;
    return {
      speedMultiplier: boost * heat,
      disabled: now < player.disabledUntil,
    };
  }

  private freezeKart(player: ServerPlayer): void {
    if (player.dead) return; // body already disabled
    player.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    player.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  // ---- Weapons ----

  private handleFire(player: ServerPlayer, input: PlayerInput, now: number): void {
    const wantFire = input.fire;
    const rising = wantFire && !player.firePressed;
    player.firePressed = wantFire;
    if (!wantFire || player.weapon === null) return;

    switch (player.weapon) {
      case WeaponType.MACHINE_GUN:
      case WeaponType.LASER:
        this.fireHitscan(player, now, input.aimAngle);
        break;
      case WeaponType.MISSILE:
        if (rising) this.fireMissile(player, input.aimAngle);
        break;
      case WeaponType.MINE:
        if (rising) this.dropMine(player, now);
        break;
      case WeaponType.SHIELD:
        if (rising) this.activateShield(player, now);
        break;
      case WeaponType.BOOST:
        if (rising) this.activateBoost(player, now);
        break;
      case WeaponType.EMP:
        if (rising) this.fireEmp(player, now);
        break;
      case WeaponType.SINGULARITY:
        if (rising) this.fireSingularity(player, input.aimAngle);
        break;
    }
  }

  /**
   * Fire direction + origin. `aimAngle` is the client's mouse offset measured in
   * SCREEN space (0 = straight up = the kart's forward, growing toward the kart's
   * right) — the chase camera rotates with the kart, so it's relative, not a
   * world compass bearing. We rotate that local aim into world space by the
   * kart's heading. aimAngle 0 (keyboard/gamepad, or no mouse movement) therefore
   * fires straight along the kart's nose.
   */
  private muzzle(player: ServerPlayer, aimAngle = 0): { origin: Vec3; dir: Vec3 } {
    const dir = aimAngle === 0
      ? forwardFromRotation(player.body.rotation())
      : aimDir(yawFromRotation(player.body.rotation()), aimAngle);
    const p = player.body.translation();
    return {
      origin: {
        x: p.x + dir.x * COMBAT.muzzleForward,
        y: p.y + COMBAT.muzzleHeight,
        z: p.z + dir.z * COMBAT.muzzleForward,
      },
      dir,
    };
  }

  /**
   * Auto-aim: pick the best living enemy inside `fovRad` of the shooter's
   * heading (shared scoring, so the client lock reticle predicts the same
   * kart), then confirm line of sight — a wall between shooter and pick kills
   * the lock rather than letting weapons track through geometry.
   */
  private acquireTarget(player: ServerPlayer, fovRad: number, range: number): ServerPlayer | null {
    const p = player.body.translation();
    const shooter = { x: p.x, z: p.z, yaw: yawFromRotation(player.body.rotation()) };
    const byNetId = new Map<number, ServerPlayer>();
    const candidates: TargetCandidate[] = [];
    for (const other of this.players.values()) {
      if (other === player || other.dead) continue;
      // Never auto-target teammates in team modes (manual fire still can).
      if (player.team !== 0 && other.team === player.team) continue;
      const o = other.body.translation();
      byNetId.set(other.netId, other);
      candidates.push({ netId: other.netId, x: o.x, z: o.z });
    }

    // LOS as an exclusion: candidates hidden behind geometry are skipped and
    // the next-best VISIBLE kart wins — identical semantics to the client's
    // reticle, so what the player sees locked is what the server fires at.
    const pick = selectTarget(shooter, candidates, fovRad, range, (netId) => {
      const victim = byNetId.get(netId)!;
      const v = victim.body.translation();
      const dist = Math.hypot(v.x - p.x, v.z - p.z);
      if (dist < 1e-3) return true;
      const dir = { x: (v.x - p.x) / dist, y: 0, z: (v.z - p.z) / dist };
      const ray = new RAPIER.Ray({ x: p.x, y: p.y + COMBAT.muzzleHeight, z: p.z }, dir);
      const hit = this.world.castRay(ray, dist - 0.6, true, undefined, undefined, undefined, player.body);
      return hit !== null && this.colliderToPlayer.get(hit.collider.handle) !== victim;
    });
    return pick ? byNetId.get(pick.netId)! : null;
  }

  private fireMissile(player: ServerPlayer, aimAngle = 0): void {
    if (this.projectiles.size >= MAX_PROJECTILES) return;
    // Lock beats manual aim: fire straight at the acquired kart and keep homing
    // on it. No lock → mouse aim (aimAngle) → barrel direction.
    const target = this.acquireTarget(player, COMBAT.autoAimFovRad, COMBAT.autoAimRange);
    const { origin, dir } = target
      ? this.muzzleAt(player, target.body.translation())
      : this.muzzle(player, aimAngle);
    const id = this.nextEntityId++ & 0xffff;
    const proj = new Projectile(
      this.world, id, player.netId, WeaponType.MISSILE, origin, dir, target?.netId ?? null,
    );
    this.projectiles.set(id, proj);
    this.colliderToProjectile.set(proj.colliderHandle, proj);
    this.consumeAmmo(player, 1);
  }

  /** Muzzle origin + direction pointing straight at a world position. */
  private muzzleAt(player: ServerPlayer, at: Vec3): { origin: Vec3; dir: Vec3 } {
    const p = player.body.translation();
    const dir = directionTo({ x: p.x, y: p.y, z: p.z }, at);
    return {
      origin: {
        x: p.x + dir.x * COMBAT.muzzleForward,
        y: p.y + COMBAT.muzzleHeight,
        z: p.z + dir.z * COMBAT.muzzleForward,
      },
      dir,
    };
  }

  private fireHitscan(player: ServerPlayer, now: number, aimAngle = 0): void {
    const stats = WEAPON_STATS[player.weapon!];
    if (now - player.lastFireTime < stats.cooldown) return; // fire-rate gate
    player.lastFireTime = now;

    // Aim assist in a tighter cone than missiles (a gun shouldn't fire
    // backwards), with a touch of jitter so assisted fire isn't a pixel laser.
    const target = this.acquireTarget(player, COMBAT.hitscanAssistFovRad, COMBAT.hitscanRange);
    let { origin, dir } = this.muzzle(player, aimAngle);
    if (target) {
      ({ origin, dir } = this.muzzleAt(player, target.body.translation()));
      const jitter = (Math.random() * 2 - 1) * COMBAT.hitscanJitterRad;
      const cos = Math.cos(jitter);
      const sin = Math.sin(jitter);
      dir = { x: dir.x * cos + dir.z * sin, y: 0, z: -dir.x * sin + dir.z * cos };
    }
    const ray = new RAPIER.Ray(origin, dir);
    const hit = this.world.castRay(ray, COMBAT.hitscanRange, true);
    let didHit = false;
    let end: Vec3 = {
      x: origin.x + dir.x * COMBAT.hitscanRange,
      y: origin.y + dir.y * COMBAT.hitscanRange,
      z: origin.z + dir.z * COMBAT.hitscanRange,
    };
    if (hit) {
      const toi = hit.timeOfImpact;
      end = { x: origin.x + dir.x * toi, y: origin.y + dir.y * toi, z: origin.z + dir.z * toi };
      const victim = this.colliderToPlayer.get(hit.collider.handle);
      if (victim && victim !== player && !victim.dead) {
        didHit = true;
        this.applyDamage(player, victim, stats.damage, dir, now, player.weapon);
      }
    }

    this.broadcast(encodeShotFired({ shooterNetId: player.netId, didHit, origin, end }));
    this.consumeAmmo(player, 1);
  }

  private dropMine(player: ServerPlayer, now: number): void {
    const p = player.body.translation();
    const id = this.nextEntityId++ & 0xffff;
    this.mines.push({
      id,
      ownerNetId: player.netId,
      position: { x: p.x, y: 0.2, z: p.z },
      armAt: now + COMBAT.mineArmMs,
      expireAt: now + WEAPON_STATS[WeaponType.MINE].lifetime,
    });
    this.consumeAmmo(player, 1);
  }

  private activateShield(player: ServerPlayer, now: number): void {
    player.shieldExpiry = now + WEAPON_STATS[WeaponType.SHIELD].lifetime;
    player.shieldHits = COMBAT.shieldCharges;
    this.consumeAmmo(player, 1);
  }

  private activateBoost(player: ServerPlayer, now: number): void {
    player.boostExpiry = now + KART_PHYSICS.boostDuration;
    this.consumeAmmo(player, 1);
  }

  /**
   * Launch the singularity orb: a slow, straight projectile (auto-aim picks the
   * initial bearing, but it never homes — the threat is WHERE it lands, not who
   * it chases). Wherever it stops — wall, kart, or end of flight — it collapses
   * into a gravity vortex via collapseSingularity().
   */
  private fireSingularity(player: ServerPlayer, aimAngle = 0): void {
    if (this.projectiles.size >= MAX_PROJECTILES) return;
    const target = this.acquireTarget(player, COMBAT.autoAimFovRad, COMBAT.autoAimRange);
    const { origin, dir } = target
      ? this.muzzleAt(player, target.body.translation())
      : this.muzzle(player, aimAngle);
    const id = this.nextEntityId++ & 0xffff;
    const proj = new Projectile(this.world, id, player.netId, WeaponType.SINGULARITY, origin, dir);
    this.projectiles.set(id, proj);
    this.colliderToProjectile.set(proj.colliderHandle, proj);
    this.consumeAmmo(player, 1);
  }

  /** The orb stops flying — leave a stationary gravity well in its place. */
  private collapseSingularity(pos: Vec3, ownerNetId: number, now: number): void {
    this.vortices.push({
      id: this.nextEntityId++ & 0xffff,
      ownerNetId,
      // Pin the well at kart-body height so its pull/damage sphere brackets karts.
      position: { x: pos.x, y: 0.9, z: pos.z },
      expireAt: now + COMBAT.vortexDurationMs,
      nextPulseAt: now, // first tug lands immediately
    });
  }

  /**
   * Gravity as discrete pulses: every vortexPulseMs, karts inside the radius
   * take an inward impulse + the per-pulse damage through applyDamage — the
   * exact knockback path combat already uses, so the shove survives the
   * velocity-driven kart step (brief control-loss coast) and shields can eat
   * pulses as counter-play. The owner is immune to their own well.
   */
  private processVortices(now: number): void {
    this.vortices = this.vortices.filter((v) => now < v.expireAt);
    const radius = WEAPON_STATS[WeaponType.SINGULARITY].radius;
    const pulseDamage = WEAPON_STATS[WeaponType.SINGULARITY].damage;
    for (const v of this.vortices) {
      if (now < v.nextPulseAt) continue;
      v.nextPulseAt = now + COMBAT.vortexPulseMs;
      const attacker = [...this.players.values()].find((p) => p.netId === v.ownerNetId) ?? null;
      for (const victim of this.players.values()) {
        if (victim.dead || victim.netId === v.ownerNetId) continue;
        const p = victim.body.translation();
        const dx = v.position.x - p.x;
        const dz = v.position.z - p.z;
        const dist = Math.hypot(dx, dz);
        if (dist > radius) continue;
        // Inward tug, stronger near the core (linear falloff to 40% at the rim).
        const dir = dist > 0.001 ? { x: dx / dist, y: 0, z: dz / dist } : { x: 0, y: 0, z: 1 };
        const strength = COMBAT.vortexPullImpulse * (1 - 0.6 * (dist / radius));
        victim.body.applyImpulse({ x: dir.x * strength, y: 0, z: dir.z * strength }, true);
        // Damage + control-loss ride applyDamage; its knockback dir points INTO
        // the well, so even that small shove drags the victim deeper.
        this.applyDamage(attacker, victim, pulseDamage, dir, now, WeaponType.SINGULARITY);
      }
    }
  }

  private fireEmp(player: ServerPlayer, now: number): void {
    const radius = WEAPON_STATS[WeaponType.EMP].radius;
    const c = player.body.translation();
    for (const other of this.players.values()) {
      if (other === player || other.dead) continue;
      const o = other.body.translation();
      if (Math.hypot(o.x - c.x, o.z - c.z) <= radius) {
        other.disabledUntil = Math.max(other.disabledUntil, now + COMBAT.empStunMs);
      }
    }
    this.consumeAmmo(player, 1);
  }

  // ---- In-match loops: style meter + Nitro Nova ----

  /** Award style, clamped to the meter cap. */
  private gainStyle(player: ServerPlayer, amount: number): void {
    player.style = Math.min(STYLE.max, player.style + amount);
  }

  /**
   * Airtime style: hangtime ≥ airtimeMinMs pays out on landing. A simple
   * height threshold — riding up a ramp counts toward the jump it launches,
   * which is the feel we want ("get air, get style").
   */
  private trackAirtime(player: ServerPlayer, now: number): void {
    if (player.dead) {
      player.airborneSince = 0;
      return;
    }
    const airborne = player.body.translation().y > 1.4;
    if (airborne) {
      if (player.airborneSince === 0) player.airborneSince = now;
      return;
    }
    if (player.airborneSince !== 0) {
      const airMs = now - player.airborneSince;
      player.airborneSince = 0;
      if (airMs >= STYLE.airtimeMinMs) {
        this.gainStyle(player, Math.min(airMs, STYLE.airtimeCapMs) * STYLE.airtimePerMs);
      }
    }
  }

  /** Rising-edge ultimate: a full style meter detonates the Nitro Nova. */
  private handleUlt(player: ServerPlayer, input: PlayerInput, now: number): void {
    const want = input.ult === true;
    const rising = want && !player.ultPressed;
    player.ultPressed = want;
    if (!rising || player.style < STYLE.max) return;

    const p = player.body.translation();
    const centre = { x: p.x, y: p.y, z: p.z };
    // Heavy radial shove first (explode's own knockback is a light 16-impulse),
    // then damage with NOVA attribution for the kill feed.
    for (const victim of this.players.values()) {
      if (victim === player || victim.dead) continue;
      const v = victim.body.translation();
      const dx = v.x - p.x;
      const dz = v.z - p.z;
      const dist = Math.hypot(dx, dz);
      if (dist > NOVA.radius) continue;
      const dir = dist > 0.001 ? { x: dx / dist, y: 0, z: dz / dist } : { x: 0, y: 0, z: 1 };
      const shove = NOVA.knockback * (1 - 0.5 * (dist / NOVA.radius));
      victim.body.applyImpulse({ x: dir.x * shove, y: 0, z: dir.z * shove }, true);
    }
    this.explode(centre, NOVA.radius, NOVA.damage, player.netId, now, WeaponType.NOVA);
    // Zero AFTER the blast: its own damage must not refund the meter.
    player.style = 0;
    this.broadcast(encodeNova({ netId: player.netId, position: centre }));
  }

  private consumeAmmo(player: ServerPlayer, n: number): void {
    player.ammo -= n;
    if (player.ammo <= 0) {
      player.ammo = 0;
      player.weapon = null;
    }
  }

  // ---- Damage / knockback / death ----

  private applyDamage(
    attacker: ServerPlayer | null,
    victim: ServerPlayer,
    amount: number,
    dir: Vec3,
    now: number,
    weapon: WeaponType | null = null, // killing-blow attribution for the kill feed
  ): void {
    if (victim.dead) return;

    // Shield absorbs a hit (charge) instead of health.
    if (now < victim.shieldExpiry && victim.shieldHits > 0) {
      victim.shieldHits -= 1;
      if (victim.shieldHits <= 0) victim.shieldExpiry = 0;
      this.broadcast(
        encodeHitConfirm({ victimNetId: victim.netId, damage: 0, dirX: dir.x, dirZ: dir.z }),
      );
      return;
    }

    victim.health -= amount;
    // Landing damage builds the attacker's style meter toward the ultimate.
    if (attacker && attacker !== victim) this.gainStyle(attacker, amount * STYLE.perDamage);

    // Knockback: push outward + briefly disable control so the shove reads.
    const kb = COMBAT.missileKnockback;
    victim.body.applyImpulse({ x: dir.x * kb, y: 0, z: dir.z * kb }, true);
    victim.disabledUntil = Math.max(victim.disabledUntil, now + COMBAT.knockbackControlLossMs);

    this.broadcast(
      encodeHitConfirm({
        victimNetId: victim.netId,
        damage: Math.round(amount),
        dirX: dir.x,
        dirZ: dir.z,
      }),
    );

    if (victim.health <= 0) this.handleDeath(victim, attacker, now, weapon);
  }

  private handleDeath(
    victim: ServerPlayer,
    killer: ServerPlayer | null,
    now: number,
    weapon: WeaponType | null = null,
  ): void {
    if (victim.dead) return; // idempotent — a hazard + projectile in one tick can't double-kill
    victim.dead = true;
    victim.health = 0;
    victim.deaths += 1;
    victim.weapon = null;
    victim.ammo = 0;
    victim.shieldExpiry = 0;
    victim.boostExpiry = 0;
    victim.disabledUntil = 0;
    // Respawn policy is the mode's (Battle Royale = one life → never).
    victim.respawnAt = this.mode.respawns() ? now + RESPAWN_MS : Number.POSITIVE_INFINITY;
    victim.body.setEnabled(false); // frozen + un-hittable until respawn

    // In-match loops FIRST: heat bounty + revenge accrue into bonusScore, and
    // the kill-scored modes (FFA/TDM) fold that into score inside onKill below
    // (score = kills + bonusScore). Objective-scored modes (KotH/CTF/BR) keep
    // their score semantics clean — no combat bonuses.
    const credited = killer && killer !== victim && killer.active ? killer : null;
    if (credited) {
      const scoreBonuses = this.mode.id === 'ffa' || this.mode.id === 'tdm';
      this.gainStyle(credited, STYLE.perKill);
      const victimTier = heatTier(victim.streak); // read BEFORE the reset below
      if (scoreBonuses && victimTier > 0) credited.bonusScore += victimTier * HEAT.bountyPerTier;
      // Revenge: the victim was the killer's nemesis (killed them last).
      if (credited.lastKilledBy === victim.netId) {
        if (scoreBonuses) credited.bonusScore += REVENGE_BONUS;
        credited.lastKilledBy = null; // grudge settled
      }
      credited.streak += 1;
      victim.lastKilledBy = credited.netId;
    }
    victim.streak = 0;
    victim.style = 0;
    victim.airborneSince = 0;

    // Scoring is delegated to the mode (kills, team score, flag drop, elimination order).
    this.mode.onKill(this.ctx, credited, victim);

    this.broadcast(
      encodeDeath({
        victimNetId: victim.netId,
        killerNetId: credited ? credited.netId : null,
        killerScore: credited ? credited.score : 0,
        // Killer-less callers default weapon to null ("the arena"), except mode
        // kills that label themselves (the Timebomb's BOMB chip).
        weapon,
      }),
    );
  }

  private processRespawns(now: number): void {
    for (const player of this.players.values()) {
      if (!player.dead || now < player.respawnAt) continue;
      const spawn = this.safestSpawn(player);
      player.body.setEnabled(true);
      player.body.setTranslation({ x: spawn.x, y: 1, z: spawn.z }, true);
      player.body.setRotation(yawQuat((spawn.angle * Math.PI) / 180), true);
      player.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      player.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      player.dead = false;
      player.health = 100;
      player.respawnAt = 0;
      this.broadcast(
        encodeRespawn({
          netId: player.netId,
          position: { x: spawn.x, y: 1, z: spawn.z },
          yaw: (spawn.angle * Math.PI) / 180,
        }),
      );
    }
  }

  /** Spawn point maximizing the minimum distance to any living enemy. */
  private safestSpawn(exclude: ServerPlayer): { x: number; z: number; angle: number } {
    const enemies = [...this.players.values()].filter((p) => p !== exclude && !p.dead);
    let best = this.map.spawnPoints[0];
    let bestScore = -Infinity;
    for (const sp of this.map.spawnPoints) {
      let minDist = Infinity;
      for (const e of enemies) {
        const ep = e.body.translation();
        minDist = Math.min(minDist, Math.hypot(ep.x - sp.x, ep.z - sp.z));
      }
      if (minDist > bestScore) {
        bestScore = minDist;
        best = sp;
      }
    }
    return best;
  }

  // ---- Projectiles / mines ----

  private resolveProjectileCollisions(now: number): void {
    const destroyed = new Set<number>();
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const proj = this.colliderToProjectile.get(h1) ?? this.colliderToProjectile.get(h2);
      if (!proj || destroyed.has(proj.id)) return;
      const otherHandle = this.colliderToProjectile.get(h1) === proj ? h2 : h1;
      if (this.colliderToProjectile.has(otherHandle)) return; // projectile-projectile

      const victim = this.colliderToPlayer.get(otherHandle);
      if (victim && victim.netId === proj.ownerNetId) return; // owner immunity

      destroyed.add(proj.id);
      if (proj.type === WeaponType.SINGULARITY) {
        this.collapseSingularity(proj.position(), proj.ownerNetId, now);
      } else {
        this.explode(proj.position(), WEAPON_STATS[proj.type].radius, WEAPON_STATS[proj.type].damage, proj.ownerNetId, now, proj.type);
      }
      this.destroyProjectile(proj);
    });
  }

  /**
   * Detonate projectiles that reach a non-owner kart. A dedicated proximity
   * sweep because a fast CCD projectile resolves its contact against a *dynamic*
   * kart body without always emitting a collision event (static walls do emit,
   * so those go through resolveProjectileCollisions). 3D distance also means a
   * missile can't sail harmlessly over a kart at the wrong height.
   */
  /** Steer each locked missile toward its target's current position; drop the
   *  lock (fly straight) when the target dies or disconnects. */
  private updateHoming(): void {
    for (const proj of this.projectiles.values()) {
      if (proj.targetNetId === null) continue;
      let target: ServerPlayer | null = null;
      for (const p of this.players.values()) {
        if (p.netId === proj.targetNetId) { target = p; break; }
      }
      if (!target || target.dead) {
        proj.targetNetId = null;
        continue;
      }
      const t = target.body.translation();
      proj.steerToward({ x: t.x, y: t.y, z: t.z }, SIM_DT);
    }
  }

  private resolveProjectileKartHits(now: number): void {
    const HIT_RADIUS = 1.3; // kart bounding radius + projectile ball
    for (const proj of [...this.projectiles.values()]) {
      const pp = proj.position();
      for (const victim of this.players.values()) {
        if (victim.dead || victim.netId === proj.ownerNetId) continue;
        const vp = victim.body.translation();
        if (Math.hypot(vp.x - pp.x, vp.y - pp.y, vp.z - pp.z) < HIT_RADIUS) {
          if (proj.type === WeaponType.SINGULARITY) {
            // Collapsing ON a kart is the direct hit — the well opens right on
            // top of them and the first pulse lands next tick.
            this.collapseSingularity(pp, proj.ownerNetId, now);
          } else {
            this.explode(pp, WEAPON_STATS[proj.type].radius, WEAPON_STATS[proj.type].damage, proj.ownerNetId, now, proj.type);
          }
          this.destroyProjectile(proj);
          break;
        }
      }
    }
  }

  private expireProjectiles(now: number): void {
    for (const proj of this.projectiles.values()) {
      if (!proj.expired(now)) continue;
      // A singularity orb that flies its full range collapses where it stops.
      if (proj.type === WeaponType.SINGULARITY) {
        this.collapseSingularity(proj.position(), proj.ownerNetId, now);
      }
      this.destroyProjectile(proj);
    }
  }

  private destroyProjectile(proj: Projectile): void {
    this.colliderToProjectile.delete(proj.colliderHandle);
    this.projectiles.delete(proj.id);
    proj.destroy(this.world);
  }

  private processMines(now: number): void {
    const survivors: Mine[] = [];
    for (const mine of this.mines) {
      if (now >= mine.expireAt) continue; // despawn
      let triggered = false;
      if (now >= mine.armAt) {
        for (const player of this.players.values()) {
          if (player.dead) continue;
          const p = player.body.translation();
          if (Math.hypot(p.x - mine.position.x, p.z - mine.position.z) <= COMBAT.mineTriggerRadius) {
            triggered = true;
            break;
          }
        }
      }
      if (triggered) {
        this.explode(mine.position, WEAPON_STATS[WeaponType.MINE].radius, WEAPON_STATS[WeaponType.MINE].damage, mine.ownerNetId, now, WeaponType.MINE);
      } else {
        survivors.push(mine);
      }
    }
    this.mines = survivors;
  }

  private processBoostRams(now: number): void {
    for (const attacker of this.players.values()) {
      if (attacker.dead || now >= attacker.boostExpiry) continue;
      const a = attacker.body.translation();
      for (const victim of this.players.values()) {
        if (victim === attacker || victim.dead) continue;
        const cd = attacker.ramCooldown.get(victim.netId) ?? 0;
        if (now < cd) continue;
        const v = victim.body.translation();
        const dx = v.x - a.x;
        const dz = v.z - a.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= 2.2) {
          const dir = dist > 0 ? { x: dx / dist, y: 0, z: dz / dist } : { x: 0, y: 0, z: 1 };
          this.applyDamage(attacker, victim, COMBAT.boostRamDamage, dir, now, WeaponType.BOOST);
          attacker.ramCooldown.set(victim.netId, now + COMBAT.boostRamCooldownMs);
        }
      }
    }
  }

  /** Radial splash: damage + knockback falling off linearly to `radius`. */
  private explode(
    center: Vec3,
    radius: number,
    maxDamage: number,
    ownerNetId: number,
    now: number,
    weapon: WeaponType | null = null,
  ): void {
    const attacker = [...this.players.values()].find((p) => p.netId === ownerNetId) ?? null;
    for (const victim of this.players.values()) {
      if (victim.dead) continue;
      const p = victim.body.translation();
      const dx = p.x - center.x;
      const dz = p.z - center.z;
      const dist = Math.hypot(dx, dz);
      if (dist > radius) continue;
      const damage = maxDamage * (1 - dist / radius);
      if (damage <= 0) continue;
      const dir = dist > 0.001 ? { x: dx / dist, y: 0, z: dz / dist } : { x: 0, y: 0, z: 1 };
      this.applyDamage(attacker, victim, damage, dir, now, weapon);
    }
  }

  // ---- Snapshot / results / reset ----

  private broadcastSnapshot(now: number): void {
    const players: WirePlayer[] = [];
    for (const p of this.players.values()) {
      const pos = p.body.translation();
      const vel = p.body.linvel();
      players.push({
        netId: p.netId,
        position: { x: pos.x, y: pos.y, z: pos.z },
        yaw: yawFromRotation(p.body.rotation()),
        velocity: { x: vel.x, y: vel.y, z: vel.z },
        health: p.health,
        weapon: p.weapon,
        ammo: p.ammo,
        score: p.score,
        deaths: p.deaths,
        lastInputSeq: p.lastInputSeq,
        status: statusBits(p, now),
        team: p.team,
        style: Math.round(p.style),
      });
    }

    const projectiles: WireProjectile[] = [];
    for (const proj of this.projectiles.values()) {
      projectiles.push({ id: proj.id, ownerNetId: proj.ownerNetId, type: proj.type, position: proj.position() });
    }
    for (const mine of this.mines) {
      projectiles.push({ id: mine.id, ownerNetId: mine.ownerNetId, type: WeaponType.MINE, position: mine.position });
    }
    for (const v of this.vortices) {
      projectiles.push({ id: v.id, ownerNetId: v.ownerNetId, type: WeaponType.SINGULARITY, position: v.position });
    }

    const snapshot: WireSnapshot = {
      tick: this.tickCount,
      timestamp: now,
      players,
      projectiles,
      pickups: this.pickups.wire(),
    };
    const buf = encodeSnapshot(snapshot);
    this.lastSnapshotBytes = buf.byteLength;
    this.broadcast(buf);
  }

  /** Report the finished match to the API for XP/progression (guarded, async). */
  private reportMatchResults(results: MatchResultEntry[]): void {
    const accountOf = (netId: number): string | undefined => {
      for (const p of this.players.values()) if (p.netId === netId) return p.accountId;
      return undefined;
    };
    const req = buildReport(this.matchId, this.mode.id, this.mapId, this.durationS, results, accountOf);
    // Ranked matches drive the Glicko-2 update on the API side (Phase 5).
    if (this.ranked) req.ranked = true;
    void reportMatch(req);
  }

  private resetForNextMatch(): void {
    this.matchId = randomUUID(); // fresh id for the next match
    this.playingStartAt = 0;
    for (const proj of [...this.projectiles.values()]) this.destroyProjectile(proj);
    this.mines = [];
    this.vortices = [];
    this.pickups.reset();
    this.mode.reset(this.ctx);

    let i = 0;
    for (const player of this.players.values()) {
      const sp = this.map.spawnPoints[i++ % this.map.spawnPoints.length];
      player.body.setEnabled(true);
      player.body.setTranslation({ x: sp.x, y: 1, z: sp.z }, true);
      player.body.setRotation(yawQuat((sp.angle * Math.PI) / 180), true);
      player.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      player.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      player.health = 100;
      player.weapon = null;
      player.ammo = 0;
      player.score = 0;
      player.kills = 0;
      player.bonusScore = 0;
      player.deaths = 0;
      player.dead = false;
      player.respawnAt = 0;
      player.shieldExpiry = 0;
      player.boostExpiry = 0;
      player.disabledUntil = 0;
      player.ramCooldown.clear();
      player.streak = 0;
      player.lastKilledBy = null;
      player.style = 0;
      player.airborneSince = 0;
      player.ultPressed = false;
      // Rebalance teams for the new match (mode-driven; TEAM_NONE for FFA).
      player.team = 0;
      player.team = this.mode.assignTeam(this.ctx, player);
    }
  }

  private broadcast(buf: ArrayBuffer, except?: WebSocket): void {
    for (const socket of this.players.keys()) {
      if (socket === except) continue;
      send(socket, buf);
    }
  }
}

function statusBits(p: ServerPlayer, now: number): number {
  let s = 0;
  if (p.dead) s |= STATUS_DEAD;
  if (now < p.shieldExpiry && p.shieldHits > 0) s |= STATUS_SHIELDED;
  if (now < p.boostExpiry) s |= STATUS_BOOSTING;
  if (now < p.disabledUntil) s |= STATUS_STUNNED;
  s |= (heatTier(p.streak) & 0b11) << STATUS_HEAT_SHIFT;
  if (p.style >= STYLE.max) s |= STATUS_NOVA_READY;
  return s;
}

function yawQuat(yaw: number): { x: number; y: number; z: number; w: number } {
  return { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
}

/**
 * World-space aim direction from a kart heading `yaw` and a screen-relative
 * `aimAngle` (0 = kart forward, +ve toward the kart's right). The local aim
 * vector (sin a, 0, -cos a) is rotated into world by the yaw-only body rotation
 * — matching {@link forwardFromRotation}, so aimAngle 0 == forwardFromRotation.
 */
function aimDir(yaw: number, aimAngle: number): Vec3 {
  const lx = Math.sin(aimAngle);
  const lz = -Math.cos(aimAngle);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return { x: lx * c + lz * s, y: 0, z: -lx * s + lz * c };
}

const WS_OPEN = 1; // ws.OPEN
function send(socket: WebSocket, buf: ArrayBuffer): void {
  if (socket.readyState === WS_OPEN) socket.send(buf);
}
