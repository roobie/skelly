import type { ActorDef } from '@skelly/engine/content';
import { simAcceleration, simRate } from '@skelly/engine/internal/core/time.ts';
import { dayPhaseAt, type PlayerSense } from '@skelly/engine/sim';
import { makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { PLAYER, physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const registry = baseRegistry();
const figureFiles = stackActorFigureFiles(registry);
const stock = registry.actors.get('shambler')!;
const scale = makeScale(0.5);
const attribute = 'fixture_agility';
const type: ActorDef = {
  ...stock,
  speed: {
    ...stock.speed,
    wanderMetresPerSimSecond: simRate(1),
    chaseMetresPerSimSecond: simRate(2),
    attributes: { [attribute]: { exponent: 1 } },
    skills: { inventoryManagement: { expert: 1.5, halfLifeLevels: 2 } },
  },
  motion: { ...stock.motion, movementAccelerationMetresPerSimSecondSquared: simAcceleration(10_000) },
  chaseMotion: {
    ...stock.chaseMotion!,
    swayDegrees: 0,
    speedMultiplier: { min: 1, max: 1 },
    stumbleChancePerSimSecond: simRate(0),
  },
  agent: { ...stock.agent!, sight: 100, nightSight: 100, speed: { backgroundStepMetres: 100 } },
};

const run = (
  background: boolean,
  definition: ActorDef = type,
  feed: 'attribute' | 'skill' | 'penalty' = 'attribute',
) => {
  const player: PlayerSense = {
    pos: [0, 1, -30],
    facing: [0, 0, 1],
    movement: 'still',
    stance: 'standing',
    lit: false,
    lightSeenFrom: 0,
    eyeHeightMetres: PLAYER.eye,
    chestHeightMetres: FIXTURE_CHEST_METRES,
  };
  const makeSystem = () =>
    new ActorSystem({
      player: () => player,
      blockSize: scale.blockSize,
      physics: physicsFor(scale),
      isSolid: (_x, y) => y === 0,
      isOpaque: () => false,
      dayPhase: () => dayPhaseAt(registry.dayCycle!, 43_200),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: figureFiles,
      attributes: new Map([...registry.attributes, [attribute, { id: attribute, name: 'Fixture agility' }]]),
      activeActorRadiusMetres: background ? 1 : 100,
      isLoaded: () => true,
      hurtPlayer: () => undefined,
    });
  const system = makeSystem();
  const normal = system.store.get(system.add(definition, [-3, 1, 0]))!;
  let attributeValue = 100;
  if (feed === 'attribute') {
    attributeValue = 200;
  }
  if (feed === 'penalty') {
    attributeValue = 10;
  }
  const boostedId = system.add(
    {
      ...definition,
      attributes: { [attribute]: attributeValue },
      skills: { inventoryManagement: feed === 'skill' ? 5 : 0 },
    },
    [3, 1, 0],
  );
  const boosted = system.store.get(boostedId)!;
  for (let tick = 0; tick < 10; tick += 1) {
    if (background) {
      system.tickBackground(0.05, tick * 0.05);
    } else {
      system.tickActive(0.05, tick * 0.05);
    }
  }
  return { normal, boosted, system, boostedId, makeSystem };
};

describe('walking actor effects', () => {
  it('preserves type-fed walking skill speed across restore', () => {
    const definition = { ...type, skills: { inventoryManagement: 5 } };
    const original = run(false, definition, 'skill');
    const restored = original.makeSystem();
    restored.restoreState(original.system.snapshotState(), () => definition);
    expect(original.boosted.horizontalSpeed).toBeGreaterThan(0);
    for (let tick = 10; tick < 20; tick += 1) {
      original.system.tickActive(0.05, tick * 0.05);
      restored.tickActive(0.05, tick * 0.05);
      expect(restored.store.get(original.boostedId)!.horizontalSpeed).toBeCloseTo(original.boosted.horizontalSpeed);
    }
  });

  it('invalidates cached walking eligibility when a leg injury changes locomotion', () => {
    const result = run(false, type, 'penalty');
    expect(result.boosted.horizontalSpeed).toBeGreaterThan(0);
    expect(result.boosted.horizontalSpeed).toBeLessThan(type.speed.crawlMetresPerSimSecond);
    result.system.injureLegs(result.boostedId, result.boosted.regions.leftLeg! + result.boosted.regions.rightLeg!);
    result.system.tickActive(0.05, 0.55);
    expect(result.boosted.horizontalSpeed).toBeGreaterThan(0);
    expect(result.boosted.horizontalSpeed).toBeCloseTo(type.speed.crawlMetresPerSimSecond);
  });

  it('keeps an authored crawler on its authored speeds despite walking feeds', () => {
    const crawler = registry.actors.get('crawler')!;
    const result = run(false, {
      ...crawler,
      speed: type.speed,
      motion: type.motion,
      chaseMotion: type.chaseMotion,
      agent: type.agent,
    });
    expect(result.normal.horizontalSpeed).toBeGreaterThan(0);
    expect(result.boosted.horizontalSpeed).toBeCloseTo(result.normal.horizontalSpeed);
  });

  it.each(['attribute', 'skill'] as const)(
    'uses each actor’s own %s feed in both foreground and background',
    (feed) => {
      const active = run(false, type, feed);
      const background = run(true, type, feed);
      for (const result of [active, background]) {
        expect(result.normal.agent?.mode).toBe('chase');
        expect(result.boosted.agent?.mode).toBe('chase');
      }
      expect(active.normal.horizontalSpeed).toBeGreaterThan(0);
      expect(background.normal.horizontalSpeed).toBeGreaterThan(0);
      expect(active.boosted.horizontalSpeed).toBeGreaterThan(active.normal.horizontalSpeed);
      expect(background.boosted.horizontalSpeed).toBeGreaterThan(background.normal.horizontalSpeed);
      expect(active.normal.horizontalSpeed).toBeCloseTo(background.normal.horizontalSpeed);
      expect(active.boosted.horizontalSpeed).toBeCloseTo(background.boosted.horizontalSpeed);
    },
  );
});
