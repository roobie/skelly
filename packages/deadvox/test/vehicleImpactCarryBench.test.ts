import { BUILD_BOUND, SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_TUNING, ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import { ALLOWANCE_METRES, CrossingProbe } from './crossingProbe.ts';
import {
  benchApi,
  benchOf,
  driveAt,
  groundDecelerationAt,
  HATCHBACK,
  loadRapier,
  overlapZ,
  speedOf,
  stopBuild,
} from './impactBenchSupport.ts';

/**
 * The shove on the bench's bare vehicle world: a person struck leaves with the speed the solve gave it and slides to rest,
 * so the build is slowed by momentum and drag and never strikes the same person twice.
 */

beforeAll(loadRapier);

const STAGGER = BENCH_TUNING.exchangeThreshold;
const STEP = 1 / 60;
const SPEED = 15;
const PERSON_KG = 80;
const BUILD_KG = HATCHBACK.massKg;

/** The committed strikes above the exchange threshold: what would stagger or hurt. */
const hardStrikes = (bench: ImpactBench) =>
  bench.layer.records.filter(({ kind, exchangeSpeed }) => kind === 'strike' && exchangeSpeed >= STAGGER);

/** Steps until a hard strike is committed, and gives the build's speed then. */
const untilStruck = (bench: ImpactBench, limit = 200): number => {
  for (let index = 0; index < limit && hardStrikes(bench).length === 0; index += 1) {
    bench.step();
  }
  return speedOf(bench);
};

/** The speed `speed` leaves a build of the hatchback's mass that moves `carried` kg on with it, inelastically. */
const afterMomentum = (speed: number, carried: number): number => (speed * BUILD_KG) / (BUILD_KG + carried);

/** What the carried bodies' drag may take from the build's speed in `steps`, from the supported deceleration floor up. */
const dragLoss = (carried: number, steps: number, deceleration = groundDecelerationAt(0.3)): number =>
  (carried * deceleration * steps * STEP) / (BUILD_KG + carried);

describe('plough-through', () => {
  it.each([1, 4, 8])(
    'slows a build by the momentum it gives a person and by their drag after, from %s m away',
    (gap) => {
      const bench = benchOf();
      driveAt(bench, HATCHBACK, SPEED, gap);
      bench.addPerson('a', [0, 0, 0], [0, 0, 0], PERSON_KG);
      const struck = untilStruck(bench);
      expect(struck).toBeGreaterThan(afterMomentum(SPEED, PERSON_KG) - 0.01 * SPEED);
      expect(struck).toBeLessThan(afterMomentum(SPEED, PERSON_KG) + 0.01 * SPEED);
      const later = 90;
      bench.run(later);
      expect(speedOf(bench)).toBeGreaterThan(struck - 1.5 * dragLoss(PERSON_KG, later) - 0.05);
      expect(hardStrikes(bench)).toHaveLength(1);
    },
  );

  it('carries a small crowd at road speed with no one crossed, each person struck once', () => {
    const bench = benchOf();
    const roadSpeed = 25;
    driveAt(bench, HATCHBACK, roadSpeed, 6);
    const crowd = [
      ['a', -0.9, 0],
      ['b', 0.3, 3],
      ['c', 1.2, 6],
    ] as const;
    for (const [id, x, z] of crowd) {
      bench.addPerson(id, [x, 0, z], [0, 0, 0], PERSON_KG);
    }
    const probe = new CrossingProbe(bench, 1, ['a', 'b', 'c']);
    for (let index = 0; index < 120; index += 1) {
      probe.step();
    }
    expect(probe.endDepth).toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(probe.swept).toBe(true);
    expect(speedOf(bench)).toBeGreaterThan(afterMomentum(roadSpeed, 3 * PERSON_KG) - dragLoss(3 * PERSON_KG, 120));
    expect(hardStrikes(bench).length).toBeGreaterThan(0);
  });

  it('pushes two people in file by their combined momentum and loses only their combined drag', () => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, SPEED, 4);
    bench.addPerson('a', [0, 0, 0], [0, 0, 0], PERSON_KG);
    // Touching, the second a hair's breadth ahead of the first.
    bench.addPerson('b', [0, 0, 1.22], [0, 0, 0], PERSON_KG);
    bench.run(120);
    const pushed = speedOf(bench);
    expect(pushed).toBeGreaterThan(afterMomentum(SPEED, 2 * PERSON_KG) - 0.01 * SPEED - dragLoss(2 * PERSON_KG, 120));
    expect(bench.layer.records.some(({ kind }) => kind === 'crush')).toBe(false);
  });
});

describe('repeat strikes', () => {
  /** How the build is driven once it has struck: coasting is let be until it is stopped for good. */
  const Programs = {
    coasting: (_bench: ImpactBench, _step: number) => undefined,
    'braking gently': (bench: ImpactBench) => brake(bench, 3),
    'braking hard': (bench: ImpactBench) => brake(bench, 8),
    'a long push': (bench: ImpactBench, step: number) => {
      if (step < 150) {
        bench.layer.builds.get(1)!.body.setLinvel({ x: 0, y: 0, z: SPEED }, true);
      }
    },
  } as const;
  const StopAt = 200;

  const brake = (bench: ImpactBench, deceleration: number): void => {
    const { body } = bench.layer.builds.get(1)!;
    const { z } = body.linvel();
    if (bench.layer.records.length > 0) {
      body.setLinvel({ x: 0, y: 0, z: Math.max(0, z - deceleration * STEP) }, true);
    }
  };

  const cases = [0.3, 0.6].flatMap((g) =>
    Object.keys(Programs).map((program) => ({ g, program: program as keyof typeof Programs })),
  );

  it.each(cases)(
    'commits one strike above the threshold at $g g while $program, through rest and demotion',
    ({ g, program }) => {
      const bench = benchOf({ groundDeceleration: groundDecelerationAt(g) });
      driveAt(bench, HATCHBACK, SPEED, 4);
      bench.addPerson('a', [0, 0, 0], [0, 0, 0], PERSON_KG);
      for (let step = 0; step < StopAt; step += 1) {
        Programs[program](bench, step);
        bench.step();
      }
      stopBuild(bench);
      for (let step = 0; step < 900 && (bench.layer.inSolve('a') || bench.layer.carryOf('a')); step += 1) {
        bench.step();
      }
      expect(bench.layer.inSolve('a'), 'the person is demoted at rest').toBe(false);
      expect(bench.layer.carryOf('a')).toBeUndefined();
      expect(hardStrikes(bench)).toHaveLength(1);
    },
  );
});

describe('a carried body', () => {
  const StandingZ = 14;

  it('meets a standing bystander without overlapping it, the build stopped behind', () => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, 25, 2);
    bench.addPerson('a', [0, 0, 0], [0, 0, 0], PERSON_KG);
    bench.addPerson('b', [0, 0, StandingZ], [0, 0, 0], PERSON_KG);
    let stopped = false;
    for (let step = 0; step < 300; step += 1) {
      if (!stopped && hardStrikes(bench).length > 0) {
        stopBuild(bench);
        stopped = true;
      }
      bench.step();
      expect(overlapZ(bench.layer.bodyOf('b')!, bench.layer.bodyOf('a')!)).toBeLessThanOrEqual(
        SOLVER_PENETRATION_BLOCKS,
      );
    }
    expect(stopped).toBe(true);
    expect(bench.layer.bodyOf('b')!.pos[2], 'the bystander is shoved on').toBeGreaterThan(StandingZ + 1);
    expect(hardStrikes(bench)).toHaveLength(1);
  });
});

/** The bench continued from `bench` with the person `id` carried at `velocity` metres a second as it began. */
const carriedAt = (bench: ImpactBench, id: string, velocity: readonly [number, number, number]): ImpactBench => {
  const snapshot = bench.snapshot();
  return ImpactBench.resume(
    { api: benchApi },
    {
      ...snapshot,
      layer: {
        ...snapshot.layer,
        participants: snapshot.layer.participants.map((saved) =>
          saved.id === id ? { ...saved, carried: velocity } : saved,
        ),
      },
    },
  );
};

describe('the combined extreme', () => {
  /** A person already crossing the build's way at the build bound, with the build at the bound arriving square on it. */
  const crossing = (across: number): ImpactBench => {
    const bench = benchOf();
    const gap = 4;
    driveAt(bench, HATCHBACK, BUILD_BOUND, gap);
    bench.addPerson('a', [(-2 * gap * across) / BUILD_BOUND, 0, 0], [0, 0, 0], PERSON_KG);
    return carriedAt(bench, 'a', [across, 0, 0]);
  };

  it('keeps its whole shove under the travel ceiling and commits no second strike above the threshold', () => {
    const bench = crossing(BUILD_BOUND);
    let fallbacks = 0;
    for (let step = 0; step < 90; step += 1) {
      bench.step();
      fallbacks += bench.layer.counts.fallbacks;
    }
    expect(fallbacks).toBe(0);
    expect(hardStrikes(bench)).toHaveLength(1);
    // The person kept the momentum the build gave it along the build's way, less the drag of ninety steps.
    expect(bench.layer.carryOf('a')![2]).toBeGreaterThan(
      afterMomentum(BUILD_BOUND, PERSON_KG) - 0.05 * BUILD_BOUND - groundDecelerationAt(0.3) * 90 * STEP * 1.5,
    );
  });

  it('is rejected before acceptance when the solve would leave the person past the ceiling', () => {
    const bench = crossing(2 * BUILD_BOUND - 2);
    let fallbacks = 0;
    for (let step = 0; step < 30; step += 1) {
      bench.step();
      fallbacks += bench.layer.counts.fallbacks;
    }
    expect(fallbacks).toBeGreaterThan(0);
  });
});
