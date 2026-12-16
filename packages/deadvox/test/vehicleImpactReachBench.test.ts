import { BUILD_BOUND, reachMetres, SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { type BenchSnapshot, ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import {
  benchApi,
  benchOf,
  differences,
  driveAt,
  HATCHBACK,
  loadRapier,
  overlapZ,
  recordsFrom,
  speedOf,
  stateOf,
  stopBuild,
} from './impactBenchSupport.ts';

/**
 * The reach decision and the speed hold on the bench's bare vehicle world: who is in the solve, and how fast a build
 * near them may move. The numbers asserted are properties, never tuned values.
 */

beforeAll(loadRapier);

/** Over the build bound, where the envelope's soft CCD no longer covers a build's closing motion. */
const OVER_BOUND = BUILD_BOUND * 1.5;

describe('the speed hold', () => {
  it('holds a build near a person to the build bound and leaves one with nobody near at its speed', () => {
    const near = benchOf();
    driveAt(near, HATCHBACK, OVER_BOUND, 2);
    near.addPerson('a', [0, 0, 0]);
    near.step();
    const alone = benchOf();
    driveAt(alone, HATCHBACK, OVER_BOUND, 2);
    alone.step();
    expect(speedOf(near)).toBeLessThanOrEqual(BUILD_BOUND * 1.001);
    expect(speedOf(alone)).toBeGreaterThan(BUILD_BOUND * 1.4);
  });
});

/** Steps `bench` and gives back what the step left, `ids` being the people to read. */
const trace = (
  bench: ImpactBench,
  steps: number,
  ids: readonly string[],
  each?: (bench: ImpactBench, i: number) => void,
) =>
  Array.from({ length: steps }, (_, offset) => {
    each?.(bench, bench.tick);
    bench.step();
    return { tick: bench.tick, state: stateOf(bench, ids), offset };
  });

describe('the reach decision', () => {
  const Steps = 260;
  const Reverse = 140;
  const Speed = 20;

  /** A build passing a person at a lateral gap with no contact, then driven back, so the person is near, far and near. */
  const passing = (): ImpactBench => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, Speed, 30);
    bench.addPerson('a', [6, 0, 0]);
    return bench;
  };
  const turnBack = (bench: ImpactBench, tick: number): void => {
    if (tick === Reverse) {
      bench.layer.builds.get(1)!.body.setLinvel({ x: 0, y: 0, z: -Speed }, true);
    }
  };

  it('repeats near, far and near again step for step, restored into a fresh harness at either transition', () => {
    const bench = passing();
    const solving: boolean[] = [];
    const whole = trace(bench, Steps, ['a'], (b, tick) => {
      turnBack(b, tick);
      solving.push(b.layer.inSolve('a'));
    });
    const flips = solving.flatMap((now, index) => (index > 0 && now !== solving[index - 1] ? [index] : []));
    expect(flips.length, 'the person is admitted, left out and admitted again').toBeGreaterThanOrEqual(3);
    for (const flip of flips) {
      for (const at of [flip - 1, flip, flip + 1]) {
        const original = passing();
        trace(original, at, ['a'], turnBack);
        const snapshot: BenchSnapshot = original.snapshot();
        const resumed = ImpactBench.resume({ api: benchApi }, snapshot);
        const after = trace(resumed, Steps - at, ['a'], turnBack);
        expect(
          differences(
            after.map(({ state }) => state),
            whole.slice(at).map(({ state }) => state),
          ).slice(0, 3),
          `restored before step ${at}`,
        ).toEqual([]);
      }
    }
  });

  it('admits a person the build is about to reach by the step it is reached, however far the solve moved the build', () => {
    // A build leaving a person at the edge of reach is out of reach after the solve moves it; the step's decision, not the
    // solved state, says who is in the solve if the host solves the step again.
    const bench = benchOf();
    const build = driveAt(bench, HATCHBACK, 0, 6);
    const edge = bench.layer.builds.radiusOf(build) + 0.97 + reachMetres(1 / 60, 0.05) - 0.1;
    const lift = 0.875 - build.body.translation().y;
    const away = Math.sqrt(edge * edge - lift * lift);
    bench.addPerson('a', [0, 0, 0]);
    build.body.setTranslation({ x: 0, y: build.body.translation().y, z: -away }, true);
    build.body.setLinvel({ x: 0, y: 0, z: -Speed }, true);
    bench.layer.beforeSolve(0);
    expect(bench.layer.isActive(1)).toBe(true);
    bench.world.step();
    bench.layer.beforeSolve(0);
    expect(bench.layer.isActive(1)).toBe(true);
    expect(bench.layer.inSolve('a')).toBe(true);
  });
});

/** Steps with the world alone, as a build steps where there is no impact layer. */
const stepsWithoutLayer = (bench: ImpactBench): void => {
  bench.world.step();
};

describe('a build alone in its component', () => {
  const lane = (x: number) =>
    ({ ...HATCHBACK, position: [x, 0.001 - HATCHBACK.boxes[0].min[1], -40], velocity: [0, 0, 20] }) as const;
  const pose = (bench: ImpactBench, id: number) => {
    const { body } = bench.layer.builds.get(id)!;
    return JSON.stringify([body.translation(), body.rotation(), body.linvel(), body.angvel()]);
  };

  it('steps exactly as in a world without the layer, with a person far away or only another build near one', () => {
    const run = (layered: boolean) => {
      const bench = benchOf();
      bench.addBuild(1, lane(0));
      bench.addBuild(2, lane(-60));
      bench.addPerson('far', [300, 0, 0]);
      bench.addPerson('struck', [0, 0, -10]);
      const poses: string[] = [];
      for (let index = 0; index < 150; index += 1) {
        if (layered) {
          bench.step();
        } else {
          stepsWithoutLayer(bench);
        }
        poses.push(pose(bench, 2));
      }
      return poses;
    };
    expect(run(true)).toEqual(run(false));
  });
});

describe('a participant that slides', () => {
  const BystanderZ = 22;

  /** A person struck at speed, the build stopped dead beside them, left to slide toward `ahead` (a bystander, a wall, or none). */
  const slide = (ahead: 'bystander' | 'wall') => {
    const bench = benchOf({
      walls:
        ahead === 'wall' ? [{ min: [-40, 0, 2 * BystanderZ], max: [40, 6, 2 * BystanderZ + 1], inSolver: true }] : [],
    });
    driveAt(bench, HATCHBACK, 15, 2);
    bench.addPerson('a', [0, 0, 0]);
    if (ahead === 'bystander') {
      bench.addPerson('b', [0, 0, 2 * BystanderZ]);
    }
    return bench;
  };
  const ids = (ahead: 'bystander' | 'wall') => (ahead === 'bystander' ? ['a', 'b'] : ['a']);
  /**
   * Stops the build the step after it first strikes, so the person slides on alone. Whether it has struck is the host's
   * own memory, which a bench restored from a save does not carry: the host keeps it across the save.
   */
  const brakeAway = () => {
    let struck = false;
    return (bench: ImpactBench): void => {
      struck ||= bench.layer.records.some(({ kind }) => kind === 'strike');
      if (struck) {
        stopBuild(bench);
      }
    };
  };

  it.each(['bystander', 'wall'] as const)(
    'stays in the solve until rest and meets a %s there, restored mid-slide',
    (ahead) => {
      const bench = slide(ahead);
      const slid: boolean[] = [];
      const brake = brakeAway();
      const whole = trace(bench, 300, ids(ahead), (b) => {
        brake(b);
        const carried = b.layer.carryOf('a') !== undefined;
        slid.push(carried);
        if (carried) {
          expect(b.layer.inSolve('a'), 'a participant with a contact velocity is in the solve').toBe(true);
        }
        if (ahead === 'bystander') {
          expect(overlapZ(b.layer.bodyOf('b')!, b.layer.bodyOf('a')!)).toBeLessThanOrEqual(SOLVER_PENETRATION_BLOCKS);
        } else {
          expect(b.layer.bodyOf('a')!.pos[2] + b.layer.bodyOf('a')!.halfWidth).toBeLessThanOrEqual(
            2 * BystanderZ + SOLVER_PENETRATION_BLOCKS,
          );
        }
      });
      expect(slid.filter(Boolean).length, 'the person slides a while after the build stopped').toBeGreaterThan(20);
      if (ahead === 'bystander') {
        expect(bench.layer.bodyOf('b')!.pos[2], 'the bystander is shoved on').toBeGreaterThan(2 * BystanderZ + 1);
      }
      const at = slid.indexOf(true) + 10;
      const original = slide(ahead);
      const hostBrake = brakeAway();
      trace(original, at, ids(ahead), hostBrake);
      const resumed = ImpactBench.resume({ api: benchApi, walls: original.walls }, original.snapshot());
      const after = trace(resumed, 300 - at, ids(ahead), hostBrake);
      expect(
        differences(
          after.map(({ state }) => state),
          whole.slice(at).map(({ state }) => state),
        ).slice(0, 3),
      ).toEqual([]);
      expect(differences(recordsFrom(resumed, at), recordsFrom(bench, at)).slice(0, 3)).toEqual([]);
    },
  );
});
