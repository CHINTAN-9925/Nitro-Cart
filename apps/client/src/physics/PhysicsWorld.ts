import RAPIER from '@dimforge/rapier3d-compat';

/**
 * Owns the Rapier physics world. Rapier's WASM must be initialized before use,
 * hence the async factory. The world uses a fixed internal timestep.
 */
export class PhysicsWorld {
  readonly world: RAPIER.World;

  static async create(): Promise<PhysicsWorld> {
    await RAPIER.init();
    return new PhysicsWorld();
  }

  private constructor() {
    const gravity = new RAPIER.Vector3(0.0, -9.81, 0.0);
    this.world = new RAPIER.World(gravity);
  }

  step(): void {
    this.world.step();
  }
}
