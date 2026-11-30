import type { ActorSystem } from '@skelly/engine/sim';
import { type Body, raycast, type Vec3 } from '@skelly/engine/world';
import type { Engine } from '@skelly/presentation/play';
import { placementWorldOf } from '../src/bench/placementWorld.ts';
import { type PlacementQueries, placeShamblerRing } from '../src/bench/shamblerPlacement.ts';

interface SpawnContext {
  readonly engine: Omit<Engine, 'isSolid' | 'isOpaque'>;
  readonly queries: PlacementQueries;
  readonly player: Body;
  readonly actors: ActorSystem;
}

/** Places a shambler behind solid geometry for the hearing-gaze fixture. */
export const spawnUnawareShambler = ({ engine, queries, player, actors }: SpawnContext): boolean => {
  const type = engine.registry.actors.get('shambler');
  if (!type) {
    return false;
  }
  const { blockSize } = engine.config.scale;
  const rayOrigin: Vec3 = [player.pos[0], player.pos[1] + 1.3 / blockSize, player.pos[2]];
  for (let attempt = 0; attempt < 16; attempt++) {
    const [position] = placeShamblerRing({
      count: 1,
      seed: engine.config.seed + actors.store.size + attempt,
      player,
      engine: placementWorldOf(engine, queries),
      occupied: [...actors.store.entries()].map(([, actor]) => actor.body),
      allowPartial: true,
      minRadiusMetres: 1.5,
      maxRadiusMetres: 2.5,
      requireSight: false,
    });
    if (!position) {
      continue;
    }
    const rayTarget = [position[0], position[1] + 1.3 / blockSize, position[2]] as const;
    const delta = [rayTarget[0] - rayOrigin[0], rayTarget[1] - rayOrigin[1], rayTarget[2] - rayOrigin[2]];
    const distance = Math.hypot(...delta);
    const direction = delta.map((coordinate) => coordinate / distance) as [number, number, number];
    if (raycast(rayOrigin, direction, distance, queries.isSolid) === undefined) {
      continue;
    }
    actors.add(type, position, [player.pos[0] - position[0], 0, player.pos[2] - position[2]]);
    return true;
  }
  return false;
};
