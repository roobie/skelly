import type { Registry } from '@skelly/engine/content';
import type { CrosshairTarget } from '@skelly/engine/internal/core/crosshairTarget.ts';
import { crosshairTarget } from '@skelly/engine/sim';
import { BlockEntities, makeScale, type Vec3 } from '@skelly/engine/world';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { dayStateAtHour } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

/** Reaches past the far wall, so the fixture never depends on the shipped shot range. */
export const FIXTURE_RANGE_BLOCKS = 120;

export const farWallTarget = (origin: Vec3, direction: Vec3, blockSize: number): CrosshairTarget => {
  const wallZ = Math.floor(origin[2] + direction[2] * 60);
  const registry = {
    blocks: [{ id: 'air' }, { id: 'fixture_wall' }],
    furniture: new Map(),
  } as unknown as Registry;
  const target = crosshairTarget(
    {
      world: { getBlock: (_x: number, _y: number, z: number) => (z === wallZ ? 1 : 0) },
      registry,
      entities: new BlockEntities(registry),
      isSolid: (_x, _y, z) => z === wallZ,
      blockSize,
    },
    origin,
    direction,
    FIXTURE_RANGE_BLOCKS,
  );
  if (!target) {
    throw new Error('The camera ray did not intersect the fixture wall');
  }
  return target;
};

export const zombieAimFixture = (registry: Registry, origin: Vec3, direction: Vec3, blockSize: number) => {
  const scale = makeScale(blockSize);
  const system = new ActorSystem({
    isSolid: () => false,
    isOpaque: () => false,
    blockSize,
    physics: physicsFor(scale),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    player: () => ({
      pos: origin,
      facing: direction,
      movement: 'still',
      lit: false,
      lightSeenFrom: 40,
      eyeHeightMetres: 1.3,
      chestHeightMetres: FIXTURE_CHEST_METRES,
    }),
    dayPhase: () => dayStateAtHour(12),
    hurtPlayer: () => undefined,
  });
  const targetPosition: Vec3 = [
    origin[0] + direction[0] * 8,
    origin[1] + direction[1] * 8 - 2,
    origin[2] + direction[2] * 8,
  ];
  system.add(registry.actors.get('shambler')!, targetPosition, [-direction[0], 0, -direction[2]]);
  const target = system.aimAt(origin, direction, FISTS_MELEE);
  if (!target) {
    throw new Error('The camera ray did not intersect the fixture shambler');
  }
  return { system, target };
};
