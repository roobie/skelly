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
