import RAPIER from '@dimforge/rapier3d-compat';
import { SIM_DT } from '@nitro-clash/shared';

/**
 * Owns the Rapier physics world. Rapier's WASM must be initialized before use,
 * hence the async factory. The world steps at exactly SIM_DT so client
 * prediction stays in lock-step with the authoritative server.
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
    this.world.integrationParameters.dt = SIM_DT;
  }

  step(): void {
    this.world.step();
  }
}
