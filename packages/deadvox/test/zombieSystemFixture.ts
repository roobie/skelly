import type { ActorSystemOptions } from '@skelly/engine/internal/core/actorSystem.ts';
import { ActorSystem as CoreActorSystem } from '@skelly/engine/sim';
import { siteGenerationOf } from '@skelly/engine/world';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const liveness = siteGenerationOf(registry);

type Defaulted = 'activeActorRadiusMetres' | 'meleeClasses' | 'damageKinds';
type FixtureOptions = Omit<ActorSystemOptions, Defaulted> & Partial<Pick<ActorSystemOptions, Defaulted>>;

/** Tests unrelated to liveness or strikes use the bundled world policy, melee classes and damage kinds. */
export class ActorSystem extends CoreActorSystem {
  constructor(options: FixtureOptions) {
    super({
      activeActorRadiusMetres: liveness.activeActorRadiusMetres,
      meleeClasses: registry.meleeClasses,
      damageKinds: registry.damageKinds,
      ...options,
    });
  }
}
