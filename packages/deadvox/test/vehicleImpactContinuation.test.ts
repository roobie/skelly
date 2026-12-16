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
        trapAtStart(bench, 'a');
        return bench;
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
  { speed, gap, massKg = 1100 }: { readonly speed: number; readonly gap: number; readonly massKg?: number },
) =>
  bench.addBuild(id, {
    massKg,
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

/**
 * Puts the person in a trap from the start: its first proxy is held, exactly as a restored hold is, and nothing holds it
 * again once it releases.
 */
const trapAtStart = (bench: ImpactBench, id: string): void => {
  const saved = bench.layer.state();
  bench.layer.restoreState({
    ...saved,
    participants: saved.participants.map((one) => (one.id === id ? { ...one, held: true } : one)),
  });
};

/**
 * The decisions of a run saved after tick `at` (or never when `at` is none) and carried on in a fresh harness: the
 * steps a trap released on, and each strike by build and episode in order. Pressure rows beside them and the step a weak
 * contact first strikes on are not compared: a fresh solver has lost the contact impulse a slow press warm-started from,
 * so a contact near the noise floor may begin a step either side. `struckBeforeSave` is how many of the decisive
 * strikes the first harness had logged when it was saved, which says where the save fell among them.
 */
const decisionsAcrossSave = (scene: Scene, at: number | undefined) => {
  const released: number[] = [];
  const options = { onRelease: (_id: string, step: number) => released.push(step) };
  let bench = scene.make(options);
  const struck = (from: ImpactBench) =>
    from.layer.records
      .filter(({ kind }) => kind === 'strike')
      .map(({ buildId, episode, step }) => ({ buildId, episode, step }));
  const before: ReturnType<typeof struck> = [];
  if (at !== undefined) {
    run(bench, scene, at);
    before.push(...struck(bench));
    bench = ImpactBench.resume({ api: benchApi, ...options }, bench.snapshot());
  }
  run(bench, scene, TOTAL);
  // A freed person is touched again by builds still creeping at it, which a fresh solver may or may not log at the noise
  // floor: only the strikes up to the release are decisions.
  const decisive = ({ step }: { step: number }) => step <= (released[0] ?? Number.POSITIVE_INFINITY);
  const strikes = [...before, ...struck(bench)].filter(decisive);
  return {
    released,
    strikes: strikes.map(({ buildId, episode }) => ({ buildId, episode })),
    struckBeforeSave: before.filter(decisive).length,
  };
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
      trapAtStart(bench, 'a');
      return bench;
    },
  });

  const decisions = (scene: Scene, at: number | undefined) => {
    const { released, strikes, struckBeforeSave } = decisionsAcrossSave(scene, at);
    return { decided: { released, strikes }, struckBeforeSave };
  };

  it.each([1, 2])(
    'releases the trap once and only for the damaging contribution, whichever build id struck it (%i)',
    (strongId) => {
      const bothWeak = decisions(pair(strongId, WEAK, 0.02), undefined).decided;
      expect(new Set(bothWeak.strikes.map(({ buildId }) => buildId)), 'both weak builds struck it').toEqual(
        new Set([1, 2]),
      );
      expect(bothWeak.released, 'two weak hits release nothing').toEqual([]);
      const { released, strikes } = decisions(pair(strongId, STRONG, 3), undefined).decided;
      expect(released, 'the strong hit releases it, once').toHaveLength(1);
      expect(new Set(strikes.map(({ buildId }) => buildId)), 'both builds struck it').toEqual(new Set([1, 2]));
    },
  );

  it.each([1, 2])(
    'releases at the same steps whenever it is saved, before, between and after the builds strikes, build %i the strong one',
    (strongId) => {
      const scene = pair(strongId, STRONG, 3);
      const whole = decisions(scene, undefined);
      expect(whole.decided.released).toHaveLength(1);
      const saves = new Set<number>();
      for (let at = 2; at <= 24; at += 1) {
        const across = decisions(scene, at);
        expect(across.decided, `saved after tick ${at}`).toEqual(whole.decided);
        saves.add(across.struckBeforeSave);
      }
      expect([...saves].sort(), 'saves fall before the first strike, between the two and after both').toEqual([
        0, 1, 2,
      ]);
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
        trapAtStart(bench, 'a');
        return bench;
      },
    };
    const whole = decisions(rolling, undefined);
    expect(whole.decided.released).toHaveLength(1);
    expect(whole.decided.strikes).toHaveLength(3);
    const saves = new Set<number>();
    for (let at = 2; at <= 36; at += 1) {
      const across = decisions(rolling, at);
      expect(across.decided, `saved after tick ${at}`).toEqual(whole.decided);
      saves.add(across.struckBeforeSave);
    }
    expect([...saves].sort(), 'saves fall between every pair of strikes').toEqual([0, 1, 2, 3]);
  });

  describe('two heavy builds squeezing a trapped person against a wall', () => {
    // Both builds close on the person at a pace the wall will not let them keep, so each strike window stays open past
    // the step it began and the period they share waits, with the compression the squeeze reads, on both of them.
    const squeezed: Scene = {
      ids: ['a'],
      make: (options) => {
        const bench = benchOf({
          ...options,
          walls: [{ min: [-40, 0, 0.45], max: [40, 12, 20], inSolver: true }],
        });
        inBand(bench, 1, LOW, { speed: 0.3, gap: 0.01, massKg: 8600 });
        inBand(bench, 2, HIGH, { speed: 0.3, gap: 0.01, massKg: 8600 });
        bench.addPerson('a', [0, 0, 0]);
        trapAtStart(bench, 'a');
        return bench;
      },
    };
    const Saves = [1, 2, 3];

    /** The layer's saved state as the first harness is saved at tick `at`. */
    const savedAt = (at: number) => {
      const bench = squeezed.make({});
      run(bench, squeezed, at);
      const state = bench.layer.state();
      return {
        windowsOpen: state.episodes.episodes.filter(({ window }) => window).length,
        period: state.participants[0]!.pressure.period,
        waiting: state.participants[0]!.pressure.records,
      };
    };

    it.each(Saves)(
      'is saved with both strike windows open and the pressure rows waiting on them after tick %i',
      (at) => {
        const { windowsOpen, period, waiting } = savedAt(at);
        expect(windowsOpen, 'both builds have a window open').toBe(2);
        expect(period?.windows, 'one period names both windows').toHaveLength(2);
        expect(waiting, 'one record is waiting').toHaveLength(1);
        expect(waiting[0]!.rows, 'a row for each step of the squeeze').toHaveLength(at);
      },
    );

    it.each(Saves)('restores those windows and waiting rows unchanged into a fresh harness after tick %i', (at) => {
      const bench = squeezed.make({});
      run(bench, squeezed, at);
      const resumed = ImpactBench.resume({ api: benchApi, walls: bench.walls }, bench.snapshot());
      expect(resumed.layer.state()).toEqual(bench.layer.state());
    });
  });
});
