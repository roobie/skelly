import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_BLOCK, ImpactBench, type Wall } from '../src/debug/driveSpike/impactBench.ts';
import { ALLOWANCE_METRES, CrossingProbe } from './crossingProbe.ts';
import { benchApi, benchOf, driveAt, loadRapier, TRUCK } from './impactBenchSupport.ts';

/**
 * The joint fallback on the bench: a build driven at a person the engine's wall will not let move. Whatever the way
 * the pin comes about, the solve is rejected, the build stays where it was and the person stays out of the wall and out
 * of the build, a fitting the host drives into the person included, at every instant of every step.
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

interface Run {
  readonly fallbacks: number;
  readonly worstWall: number;
  /** The deepest any part of the build sank into a person at the end of a step, in metres. */
  readonly deepestSink: number;
  /** Whether no part of the build crossed into a person at any instant of any step beyond the allowance. */
  readonly swept: boolean;
  /** The most the build moved in a step it was held. */
  readonly heldMotion: number;
}

/** Steps the bench and reads the pin of each of the `ids` after every step. */
const pin = (bench: ImpactBench, ids: readonly string[], beforeStep?: (tick: number) => void): Run => {
  const run = { fallbacks: 0, worstWall: Number.NEGATIVE_INFINITY, heldMotion: 0 };
  const probe = new CrossingProbe(bench, 1, ids);
  for (let tick = 0; tick < STEPS; tick += 1) {
    beforeStep?.(tick);
    const before = bench.layer.builds.get(1)!.body.translation().z;
    probe.step();
    run.fallbacks += bench.layer.counts.fallbacks;
    if (bench.layer.counts.fallbacks > 0) {
      run.heldMotion = Math.max(run.heldMotion, Math.abs(bench.layer.builds.get(1)!.body.translation().z - before));
    }
    for (const id of ids) {
      const person = bench.layer.bodyOf(id)!;
      run.worstWall = Math.max(run.worstWall, person.pos[2] + person.halfWidth - WALL_FRONT);
    }
  }
  return { ...run, deepestSink: probe.endDepth, swept: probe.swept };
};

interface Pin {
  readonly name: string;
  readonly ids: readonly string[];
  readonly wall?: number;
  readonly make: (bench: ImpactBench) => ((tick: number) => void) | undefined;
  /** False where the build touches only a person the fallback did not take, so it is not held: the second of a chain. */
  readonly holdsBuild?: false;
}

/** A fitting `half` across that the host drives forward, `speed` metres a second, from inside the build to past the person. */
const armDrivenInto = (bench: ImpactBench, half: readonly [number, number, number], speed: number) => {
  const build = bench.layer.builds.get(1)!;
  const arm = bench.layer.builds.attachGear(
    build,
    { buildId: 1, fittingId: 'arm', partId: 'arm-000', role: 'fitting' },
    { half, centre: [0, 1, 2.2] },
  );
  return (tick: number) => bench.layer.builds.place(arm, [0, 1, 2.2 + Math.min(3, (tick * speed) / 60)]);
};

const pins: readonly Pin[] = [
  {
    name: 'a build that arrives at a person pinned against the wall',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 1.2]);
    },
  },
  {
    name: 'a slow build already in contact with the person',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 2, -0.58);
      bench.addPerson('a', [0, 0, 1.2]);
    },
  },
  {
    name: 'a person who walks into the build',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 8, 4);
      bench.addPerson('a', [0, 0, 1.2], [0, 0, -4]);
    },
  },
  {
    name: 'a fitting that moves into the person',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 1, 0.6);
      const drive = armDrivenInto(bench, [0.4, 0.2, 0.1], 4);
      bench.addPerson('a', [0, 0, 1.2]);
      return drive;
    },
  },
  {
    name: 'a thin fitting the host drives into the person, stopped only by the wall',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 1, 0.6);
      const drive = armDrivenInto(bench, [0.4, 0.2, 0.01], 4);
      bench.addPerson('a', [0, 0, 1.2]);
      return drive;
    },
  },
  {
    name: 'a thin fitting driven into the person from a build standing still',
    ids: ['a'],
    make: (bench) => {
      driveAt(bench, TRUCK, 0, 0.6);
      const drive = armDrivenInto(bench, [0.4, 0.2, 0.01], 4);
      bench.addPerson('a', [0, 0, 1.2]);
      return drive;
    },
  },
  {
    name: 'a second person the first is pressed into',
    ids: ['a', 'b'],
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

  it.each(pins)('keeps every part of the build out of the person, whole path included, for $name', (scenario) => {
    const { deepestSink, swept } = run(scenario);
    expect(deepestSink, 'no part ends inside a person past the solver allowance').toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(swept, 'no part crosses a person at any instant of a step').toBe(true);
  });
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

describe('a build the fallback froze', () => {
  const [
    {
      max: [HullHalfWidth],
    },
  ] = TRUCK.boxes;
  const frozenTruck = () => {
    const bench = benchOf({ walls: [wallOf(20)] });
    driveAt(bench, TRUCK, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    for (let tick = 0; tick < STEPS && bench.layer.counts.fallbacks === 0; tick += 1) {
      bench.step();
    }
    return bench;
  };

  /** How far into the truck's side, in metres, a person the engine walks at it ends, before the next solve. */
  const walkedIntoHull = (bench: ImpactBench): { intoHull: number; moved: number } => {
    const { x, z } = bench.layer.builds.get(1)!.body.translation();
    const start = (x + HullHalfWidth + 0.4) / BENCH_BLOCK;
    const beside = bench.addPerson('c', [start, 0, z / BENCH_BLOCK], [-4, 0, 0]);
    bench.walk('c', 20);
    return {
      intoHull: x + HullHalfWidth - (beside.pos[0] - beside.halfWidth) * BENCH_BLOCK,
      moved: start - beside.pos[0],
    };
  };

  it('blocks a person the engine walks into it before the engine counts the build as standing', () => {
    const frozen = frozenTruck();
    expect(frozen.layer.counts.fallbacks, 'the pin takes the joint fallback').toBeGreaterThan(0);
    const { intoHull, moved } = walkedIntoHull(frozen);
    expect(intoHull, 'the person stops at the frozen hull').toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(moved, 'and was walking into it').toBeGreaterThan(0);
  });

  it('blocks it after a resume in a fresh harness too, since the frozen builds are saved', () => {
    const frozen = frozenTruck();
    expect(frozen.layer.counts.fallbacks, 'the pin takes the joint fallback').toBeGreaterThan(0);
    const resumed = ImpactBench.resume({ api: benchApi, walls: [wallOf(20)] }, frozen.snapshot());
    const { intoHull, moved } = walkedIntoHull(resumed);
    expect(intoHull, 'the person stops at the frozen hull').toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(moved, 'and was walking into it').toBeGreaterThan(0);
  });

  it('blocks it at a fitting outside the hull after a resume, which the build spec does not name', () => {
    const walls = [wallOf(20)];
    const bench = benchOf({ walls });
    driveAt(bench, TRUCK, 0, 0.6);
    const drive = armDrivenInto(bench, [0.4, 0.2, 0.01], 4);
    bench.addPerson('a', [0, 0, 1.2]);
    for (let tick = 0; tick < STEPS && bench.layer.counts.fallbacks === 0; tick += 1) {
      drive(tick);
      bench.step();
    }
    expect(bench.layer.counts.fallbacks, 'the pin takes the joint fallback').toBeGreaterThan(0);
    const resumed = ImpactBench.resume({ api: benchApi, walls }, bench.snapshot());
    const build = resumed.layer.builds.get(1)!;
    const arm = build.colliders.find(({ tag }) => tag.role === 'fitting')!;
    const { x, y, z } = build.body.translation();
    const [armX, armZ] = [x + arm.centre[0], z + arm.centre[2]];
    const start = (armX + arm.half[0] + 0.4) / BENCH_BLOCK;
    const person = resumed.addPerson('c', [start, 0, armZ / BENCH_BLOCK], [-4, 0, 0]);
    expect(y + arm.centre[1], 'the fitting is at the height of a person').toBeGreaterThan(0);
    resumed.walk('c', 20);
    const intoArm = armX + arm.half[0] - (person.pos[0] - person.halfWidth) * BENCH_BLOCK;
    expect(intoArm, 'the person stops at the fitting').toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(start - person.pos[0], 'and was walking into it').toBeGreaterThan(0);
  });
});
