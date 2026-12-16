import { beforeAll, describe, expect, it } from 'vitest';
import { type BenchOptions, ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import {
  benchApi,
  benchOf,
  differences,
  driveAt,
  HATCHBACK,
  loadRapier,
  recordsFrom,
  stateOf,
} from './impactBenchSupport.ts';

/**
 * Continuation: a bench restored into a fresh harness from what the layer saves, with no solver handle and no retained
 * mutable object, goes on as the run it was taken from. Decisions and identities match exactly; numbers match to the
 * solver's noise, because a fresh solver world has lost the contact impulses it warm-started from.
 */

beforeAll(loadRapier);

const TOTAL = 140;
/** Ticks compared after the restore: a fresh solver's small differences grow through contact, so a long tail only measures chaos. */
const HORIZON = 25;

interface Scene {
  readonly make: (options?: Omit<BenchOptions, 'api'>) => ImpactBench;
  /** What the host does before each tick, whichever harness it runs in. */
  readonly script?: (bench: ImpactBench) => void;
  readonly ids: readonly string[];
}

const run = (bench: ImpactBench, scene: Scene, until: number) => {
  while (bench.tick < until) {
    scene.script?.(bench);
    bench.step();
  }
};

/** A run taken to the end, and the states each tick left. */
const wholeRun = (scene: Scene, options: Omit<BenchOptions, 'api'>) => {
  const bench = scene.make(options);
  const states: unknown[] = [];
  while (bench.tick < TOTAL) {
    scene.script?.(bench);
    bench.step();
    states.push(stateOf(bench, scene.ids));
  }
  return { bench, states };
};

/** What differs between the whole run and one restored into a fresh harness at `at`; empty when it continues as one. */
const restoredAt = (scene: Scene, at: number) => {
  const wholeOptions = { onRelease: () => undefined };
  const { bench: whole, states } = wholeRun(scene, wholeOptions);
  const first = scene.make(wholeOptions);
  run(first, scene, at);
  const resumed = ImpactBench.resume({ api: benchApi, ...wholeOptions }, first.snapshot());
  const after: unknown[] = [];
  while (resumed.tick < Math.min(TOTAL, at + HORIZON)) {
    scene.script?.(resumed);
    resumed.step();
    after.push(stateOf(resumed, scene.ids));
  }
  return [
    ...differences(after, states.slice(at, at + HORIZON)),
    ...differences(
      recordsFrom(resumed, at),
      recordsFrom(whole, at).filter(({ at: step }) => step < at + HORIZON),
    ),
  ].slice(0, 3);
};

describe('continuation from a fresh harness', () => {
  const struck: Scene = {
    ids: ['a', 'b'],
    make: (options) => {
      const bench = benchOf(options);
      driveAt(bench, HATCHBACK, 14, 3);
      bench.addPerson('a', [0, 0, 0]);
      bench.addPerson('b', [0, 0, 14]);
      return bench;
    },
  };

  it('carries a strike through, restored before, during and after its window, with a bystander in the way', () => {
    const window = wholeRun(struck, {}).bench.layer.records.filter(({ kind }) => kind !== 'stop');
    const first = window[0]!.step;
    const last = window.at(-1)!.step;
    expect(last).toBeGreaterThan(first);
    for (let at = first - 3; at <= first + 8; at += 1) {
      expect(restoredAt(struck, at), `restored before tick ${at}`).toEqual([]);
    }
  });

  it('carries a participant held by a trap through its release, restored before it and after', () => {
    const held: Scene = {
      ids: ['a'],
      make: (options) => {
        const bench = benchOf(options);
        driveAt(bench, HATCHBACK, 14, 4);
        bench.addPerson('a', [0, 0, 1.2]);
        return bench;
      },
      script: (bench) => {
        if (bench.tick === 0 || (bench.layer.inSolve('a') && !bench.layer.isHeld('a') && bench.tick < 20)) {
          bench.layer.hold('a');
        }
      },
    };
    const released: number[] = [];
    wholeRun(held, { onRelease: (_id, step) => released.push(step) });
    expect(released, 'the strong hit releases the trap').toHaveLength(1);
    for (const at of [released[0]! - 6, released[0]! - 1, released[0]! + 1]) {
      expect(restoredAt(held, at), `restored before tick ${at}`).toEqual([]);
    }
  });

  it('carries on after a person is removed and another takes the freed handle', () => {
    const swapped: Scene = {
      ids: ['b', 'c'],
      make: (options) => {
        const bench = benchOf(options);
        driveAt(bench, HATCHBACK, 14, 3);
        bench.addPerson('a', [0, 0, 0]);
        bench.addPerson('b', [0, 0, 14]);
        return bench;
      },
      script: (bench) => {
        if (bench.tick === 30) {
          bench.layer.retire('a');
        }
        if (bench.tick === 34) {
          bench.addPerson('c', [3, 0, 14]);
        }
      },
    };
    for (const at of [28, 32, 36, 60]) {
      expect(restoredAt(swapped, at), `restored before tick ${at}`).toEqual([]);
    }
  });
});

/**
 * A build of one box `from` to `to` metres up, `gap` metres behind a person at the origin and heading for it at `speed`.
 * Builds in different bands pass over one another, so several strike the one person from the same side with no squeeze
 * between them.
 */
const inBand = (
  bench: ImpactBench,
  id: number,
  [from, to]: readonly [number, number],
  { speed, gap }: { readonly speed: number; readonly gap: number },
) =>
  bench.addBuild(id, {
    massKg: 1100,
    boxes: [{ min: [-0.85, 0, -2.1], max: [0.85, to - from, 2.1] }],
    position: [0, from + 0.001, -(0.3 + gap + 2.1)],
    velocity: [0, 0, speed],
  });

/** The bands a person's body is struck in, low to high; each is clear of the next by more than a build falls before it arrives. */
const LOW: readonly [number, number] = [0, 0.4];
const MIDDLE: readonly [number, number] = [0.6, 0.95];
const HIGH: readonly [number, number] = [1.15, 1.7];

/** A speed no trap releases for, and one it does, in metres a second. */
const WEAK = 0.1;
const STRONG = 14;

/** Holds the person in a trap until it first releases, as the game's trap does while the person is in the solve. */
const trapped =
  (id: string) =>
  (bench: ImpactBench): void => {
    if (bench.tick === 0 || (bench.layer.inSolve(id) && !bench.layer.isHeld(id) && bench.tick < 20)) {
      bench.layer.hold(id);
    }
  };

/**
 * The decisions of a run saved after tick `at` (or never when `at` is none) and carried on in a fresh harness: the
 * steps a trap released on, and each strike by build and episode in order. Pressure rows beside them and the step a weak
 * contact first strikes on are not compared: a fresh solver has lost the contact impulse a slow press warm-started from,
 * so a contact near the noise floor may begin a step either side.
 */
const decisionsAcrossSave = (scene: Scene, at: number | undefined) => {
  const released: number[] = [];
  const options = { onRelease: (_id: string, step: number) => released.push(step) };
  let bench = scene.make(options);
  const struck = (from: ImpactBench) =>
    from.layer.records.filter(({ kind }) => kind === 'strike').map(({ buildId, episode }) => ({ buildId, episode }));
  const before: ReturnType<typeof struck> = [];
  if (at !== undefined) {
    run(bench, scene, at);
    before.push(...struck(bench));
    bench = ImpactBench.resume({ api: benchApi, ...options }, bench.snapshot());
  }
  run(bench, scene, TOTAL);
  return { released, strikes: [...before, ...struck(bench)] };
};

describe('builds striking one trapped person in turn', () => {
  /** A weak build low and another above it that hits at `speed`, both on the trapped person within a window of each other. */
  const pair = (upperId: number, upperSpeed: number, upperGap: number): Scene => ({
    ids: ['a'],
    make: (options) => {
      const bench = benchOf(options);
      inBand(bench, 3 - upperId, LOW, { speed: WEAK, gap: 0.01 });
      inBand(bench, upperId, HIGH, { speed: upperSpeed, gap: upperGap });
      bench.addPerson('a', [0, 0, 0]);
      return bench;
    },
    script: trapped('a'),
  });

  it.each([1, 2])(
    'releases the trap once and only for the damaging contribution, whichever build id struck it (%i)',
    (strongId) => {
      const struck = pair(strongId, STRONG, 3);
      const bothWeak = pair(strongId, WEAK, 0.4);
      expect(decisionsAcrossSave(bothWeak, undefined).released, 'two weak hits release nothing').toEqual([]);
      const { released, strikes } = decisionsAcrossSave(struck, undefined);
      expect(released, 'the strong hit releases it, once').toHaveLength(1);
      expect(new Set(strikes.map(({ buildId }) => buildId)), 'both builds struck it').toEqual(new Set([1, 2]));
    },
  );

  it.each([1, 2])(
    'releases at the same steps whenever it is saved between the builds windows closing, build %i the strong one',
    (strongId) => {
      const scene = pair(strongId, STRONG, 3);
      const whole = decisionsAcrossSave(scene, undefined);
      expect(whole.released).toHaveLength(1);
      for (let at = 2; at <= 24; at += 1) {
        expect(decisionsAcrossSave(scene, at), `saved after tick ${at}`).toEqual(whole);
      }
    },
  );

  it('keeps one release when windows roll from three builds, saved at every tick of the record', () => {
    const rolling: Scene = {
      ids: ['a'],
      make: (options) => {
        const bench = benchOf(options);
        inBand(bench, 1, LOW, { speed: WEAK, gap: 0.01 });
        inBand(bench, 2, MIDDLE, { speed: WEAK, gap: 0.015 });
        inBand(bench, 3, HIGH, { speed: STRONG, gap: 3 });
        bench.addPerson('a', [0, 0, 0]);
        return bench;
      },
      script: trapped('a'),
    };
    const whole = decisionsAcrossSave(rolling, undefined);
    expect(whole.released).toHaveLength(1);
    expect(whole.strikes).toHaveLength(3);
    for (let at = 2; at <= 36; at += 1) {
      expect(decisionsAcrossSave(rolling, at), `saved after tick ${at}`).toEqual(whole);
    }
  });
});
