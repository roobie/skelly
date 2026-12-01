import { FUSED_MASS_FIGURE_SEED } from '@skelly/engine/pose';
import { type ActorSystem, actorAttackReachForDef, actorBodyDimensions } from '@skelly/engine/sim';
import type { Body } from '@skelly/engine/world';
import type { Engine } from '@skelly/presentation/play';
import { placementWorldOf } from '../bench/placementWorld.ts';
import { type PlacementQueries, placeShamblerRing } from '../bench/shamblerPlacement.ts';

/** What a debug spawn needs: the engine's content, the session's solid rule, the player to keep clear of and the actors to join. */
export interface SpawnContext {
  readonly engine: Omit<Engine, 'isSolid' | 'isOpaque'>;
  readonly queries: PlacementQueries;
  readonly player: Body;
  readonly actors: ActorSystem;
}

/** Places as many requested zombies as fit, clear of the player, each other, and solid world. */
export const spawnActorType = (
  { engine, queries, player, actors }: SpawnContext,
  options: { readonly typeId: string; readonly count: number },
): number => {
  const { typeId, count } = options;
  const type = engine.registry.actors.get(typeId);
  if (!type) {
    return 0;
  }
  // Reach differs by figure only for the fused mass, which has one seed.
  const figure = actors.figureFor(type, type.model === 'fused-mass' ? FUSED_MASS_FIGURE_SEED : type.figureSeeds![0]!);
  const positions = placeShamblerRing({
    count,
    seed: engine.config.seed + actors.store.size,
    player,
    engine: placementWorldOf(engine, queries),
    occupied: [...actors.store.entries()].map(([, actor]) => actor.body),
    bodyDimensions: actorBodyDimensions(type, engine.config.scale.blockSize),
    minRadiusMetres: Math.max(8, actorAttackReachForDef(type, figure.body) + 1),
    allowPartial: true,
  });
  for (const pos of positions) {
    actors.add(type, pos, [player.pos[0] - pos[0], 0, player.pos[2] - pos[2]]);
  }
  return positions.length;
};

export const spawnShamblers = (context: SpawnContext, count: number): number =>
  spawnActorType(context, { typeId: 'shambler', count });
