import type { ActorSystemOptions } from '@skelly/engine/internal/core/actorSystem.ts';
import { ActorSystem as CoreActorSystem } from '@skelly/engine/sim';
import { siteGenerationOf } from '@skelly/engine/world';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const liveness = siteGenerationOf(registry);

type FixtureOptions = Omit<ActorSystemOptions, 'activeActorRadiusMetres' | 'meleeClasses'> &
  Partial<Pick<ActorSystemOptions, 'activeActorRadiusMetres' | 'meleeClasses'>>;

/** Tests unrelated to liveness or strikes use the bundled world policy and melee classes. */
export class ActorSystem extends CoreActorSystem {
  constructor(options: FixtureOptions) {
    super({
      activeActorRadiusMetres: liveness.activeActorRadiusMetres,
      meleeClasses: registry.meleeClasses,
      ...options,
    });
  }
}
