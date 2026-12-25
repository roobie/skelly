import { requireDayCycle } from '@skelly/engine/content';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale, type SolidAt, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { ActorSystem } from './actorSystemFixture.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';

const registry = baseRegistry();
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const FLOOR: SolidAt = (_x, y) => y === 0;
/** A wall across z = 0 that two shamblers see through, so they chase the player beyond it and bash. */
const solid: SolidAt = (x, y, z) => FLOOR(x, y, z) || (z === 0 && y >= 1 && y <= 4);
const LETHAL = { damage: 1_000_000, kind: 'heat' } as const;

it('applies a bash harm after every actor has moved, and the actor it kills takes no further part in the tick', () => {
  const sense = (): PlayerSense => ({
    pos: [5, 1, -6],
    facing: [0, 0, 1],
    movement: 'walking',
    lit: true,
    lightSeenFrom: 40,
    eyeHeightMetres: 1.3,
    chestHeightMetres: FIXTURE_CHEST_METRES,
    stance: 'standing',
  });
  let death: { id: number; survivorAt: Vec3; apartBlocks: number } | undefined;
  const system = new ActorSystem({
    player: sense,
    isSolid: solid,
    isOpaque: FLOOR,
    dayPhase: () => dayPhaseAt(requireDayCycle(registry), 12 * 3600),
    blockSize: SCALE.blockSize,
    physics: physicsFor(SCALE),
    tuning: TEST_SENSE_TUNING,
    actorFigureFiles: stackActorFigureFiles(registry),
    activeActorRadiusMetres: 10_000,
    hurtPlayer: () => undefined,
    bashableAhead: () => true,
    // Only the first shambler is harmed, so the one that takes its turn after it survives to be watched.
    bashObstacle: (_ahead, _blow, striker) => ({
      outcome: 'damaged',
      shoved: false,
      ...(striker === system.store.get(first)?.body ? { harm: LETHAL } : {}),
    }),
    onDeath: (id, actor) => {
      const survivor = system.store.get(second)!.body;
      death = {
        id,
        survivorAt: [...survivor.pos],
        apartBlocks: Math.hypot(survivor.pos[0] - actor.body.pos[0], survivor.pos[2] - actor.body.pos[2]),
      };
    },
  });
  // Both stand in one spot, so the bodies still overlap when the first blow lands.
  const first = system.add(SHAMBLER, [5, 1, 2]);
  const second = system.add(SHAMBLER, [5, 1, 2]);
  let before: Vec3 = [0, 0, 0];
  for (let frame = 0; frame < 600 && !death; frame++) {
    before = [...system.store.get(second)!.body.pos];
    system.tick(1 / 60);
  }
  const survivor = system.store.get(second)!;

  expect(death?.id).toBe(first);
  expect(system.store.get(first)).toBeUndefined();
  // Not vacuous: the survivor moved in that tick, and the dead body was close enough to have pushed it.
  expect(death!.survivorAt).not.toEqual(before);
  expect(death!.apartBlocks).toBeLessThan(2 * survivor.body.halfWidth);
  // It had finished moving when the harm landed, and the dead body pushed it no further.
  expect(survivor.body.pos).toEqual(death!.survivorAt);
});
