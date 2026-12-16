import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_BLOCK, type ImpactBench, type Wall } from '../src/debug/driveSpike/impactBench.ts';
import { benchOf, driveAt, loadRapier, TRUCK } from './impactBenchSupport.ts';

/**
 * The joint fallback on the bench: a build driven at a person the engine's wall will not let move. Whatever the way
 * the pin comes about, the solve is rejected, the build stays where it was and the person stays out of the wall and,
 * where the build has geometry in the engine's world, out of the build. What the engine does with the person's
 * interval afterwards needs that geometry, which the bench does not have yet.
 */

beforeAll(loadRapier);

const WALL_FRONT = 2;
const STEPS = 150;
/** A wall only the engine knows, thick enough that the solve is not given it as obstructions. */
const wallOf = (thickness: number): Wall => ({
  min: [-40, 0, WALL_FRONT],
  max: [40, 12, WALL_FRONT + thickness],
  inSolver: false,
});
/** More cells than one discovery pass returns. */
const BEYOND_DISCOVERY = 80;

const WALL_ALLOWANCE = SOLVER_PENETRATION_BLOCKS + 0.011;
const OVERLAP_ALLOWANCE = SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK;

/** How far the build's hull reaches into the person from behind, in metres; negative when apart. */
const hullInto = (bench: ImpactBench, id: string): number => {
  const person = bench.layer.bodyOf(id)!;
  const build = bench.layer.builds.get(1)!;
  const [hull] = build.colliders;
  return (
    build.body.translation().z + hull!.centre[2] + hull!.half[2] - (person.pos[2] - person.halfWidth) * BENCH_BLOCK
  );
};

interface Run {
  readonly fallbacks: number;
  readonly worstWall: number;
  readonly worstHull: number;
  /** The most the build moved in a step it was held. */
  readonly heldMotion: number;
}

/** Steps the bench and reads the pin of each of the `ids` after every step. */
const pin = (bench: ImpactBench, ids: readonly string[], beforeStep?: (tick: number) => void): Run => {
  const run = { fallbacks: 0, worstWall: Number.NEGATIVE_INFINITY, worstHull: Number.NEGATIVE_INFINITY, heldMotion: 0 };
  for (let tick = 0; tick < STEPS; tick += 1) {
    beforeStep?.(tick);
    const before = bench.layer.builds.get(1)!.body.translation().z;
    bench.step();
    run.fallbacks += bench.layer.counts.fallbacks;
    if (bench.layer.counts.fallbacks > 0) {
      run.heldMotion = Math.max(run.heldMotion, Math.abs(bench.layer.builds.get(1)!.body.translation().z - before));
    }
    for (const id of ids) {
      const person = bench.layer.bodyOf(id)!;
      run.worstWall = Math.max(run.worstWall, person.pos[2] + person.halfWidth - WALL_FRONT);
    }
    run.worstHull = Math.max(run.worstHull, hullInto(bench, ids[0]!));
  }
  return run;
};

interface Pin {
  readonly name: string;
  readonly ids: readonly string[];
  readonly wall?: number;
  readonly make: (bench: ImpactBench) => ((tick: number) => void) | undefined;
  /** Whether the hull is kept out of the person: where it is not, the case says so as a known failure. */
  readonly hullKeptOut: boolean;
  /** False where the build touches only a person the fallback did not take, so it is not held: the second of a chain. */
  readonly holdsBuild?: false;
}

const pins: readonly Pin[] = [
  {
    name: 'a build that arrives at a person pinned against the wall',
    ids: ['a'],
    hullKeptOut: true,
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 1.2]);
    },
  },
  {
    name: 'a slow build already in contact with the person',
    ids: ['a'],
    hullKeptOut: false,
    make: (bench) => {
      driveAt(bench, TRUCK, 2, -0.58);
      bench.addPerson('a', [0, 0, 1.2]);
    },
  },
  {
    name: 'a person who walks into the build',
    ids: ['a'],
    hullKeptOut: true,
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 1.2], [0, 0, -4]);
    },
  },
  {
    name: 'a fitting that moves into the person',
    ids: ['a'],
    hullKeptOut: true,
    make: (bench) => {
      const build = driveAt(bench, TRUCK, 1, 0.6);
      const arm = bench.layer.builds.attachGear(
        build,
        { buildId: 1, fittingId: 'arm', partId: 'arm-000', role: 'fitting' },
        { half: [0.4, 0.2, 0.1], centre: [0, 1, 2.2] },
      );
      bench.addPerson('a', [0, 0, 1.2]);
      return (tick) => bench.layer.builds.place(arm, [0, 1, 2.2 + Math.min(3, (tick * 4) / 60)]);
    },
  },
  {
    name: 'a second person the first is pressed into',
    ids: ['a', 'b'],
    hullKeptOut: true,
    holdsBuild: false,
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 0]);
      bench.addPerson('b', [0, 0, 1.2]);
    },
  },
  {
    name: 'a wall thicker than one discovery pass finds',
    ids: ['a'],
    wall: BEYOND_DISCOVERY,
    hullKeptOut: true,
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 1.2]);
    },
  },
];

describe('the joint fallback against a wall only the engine knows', () => {
  const run = ({ ids, make, wall = 20 }: Pin) => {
    const bench = benchOf({ walls: [wallOf(wall)] });
    return pin(bench, ids, make(bench));
  };

  it.each(pins)('takes the fallback, holds the build and keeps the people out of the wall for $name', (scenario) => {
    const { fallbacks, worstWall, heldMotion } = run(scenario);
    expect(fallbacks, 'the pin takes the joint fallback').toBeGreaterThan(0);
    expect(worstWall, 'a person never ends inside the wall').toBeLessThanOrEqual(WALL_ALLOWANCE);
    if (scenario.holdsBuild !== false) {
      expect(heldMotion, 'a held build stays where it was').toBeLessThan(1e-6);
    }
  });

  it.each(pins.filter(({ hullKeptOut }) => hullKeptOut))('keeps the hull out of the person for $name', (scenario) => {
    expect(run(scenario).worstHull).toBeLessThanOrEqual(OVERLAP_ALLOWANCE);
  });

  it.fails.each(pins.filter(({ hullKeptOut }) => !hullKeptOut))(
    'keeps the hull out of the person for $name (known to fail: the compression squeeze runs ahead of the fallback)',
    (scenario) => {
      expect(run(scenario).worstHull).toBeLessThanOrEqual(OVERLAP_ALLOWANCE);
    },
  );
});

describe('a participant the pin does not concern', () => {
  it('is neither injured, staggered nor released by the pin of another', () => {
    const released: string[] = [];
    const bench = benchOf({ walls: [wallOf(20)], onRelease: (id) => released.push(id) });
    driveAt(bench, TRUCK, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    bench.addPerson('b', [24, 0, 1.2]);
    bench.layer.hold('b');
    expect(pin(bench, ['a']).fallbacks).toBeGreaterThan(0);
    expect(released).toEqual([]);
    expect(bench.layer.records.filter(({ participantId }) => participantId === 'b')).toEqual([]);
    const [x, , z] = bench.layer.bodyOf('b')!.pos;
    expect([x, z], 'the person far from the build has not moved').toEqual([24, 1.2]);
  });
});
