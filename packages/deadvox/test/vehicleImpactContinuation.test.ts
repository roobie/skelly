import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_BLOCK, type BenchOptions, ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import type { ImpactState } from '../src/vehicleImpact/impactLayer.ts';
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
 * Continuation: a bench restored into a fresh harness from what the layer saves and the solver world it stood in, with no
 * retained mutable object, goes on as the run it was taken from: decisions, identities and numbers match exactly.
 */

beforeAll(loadRapier);

type Pressure = ImpactState['participants'][number]['pressure'];

const TOTAL = 140;
/** Ticks compared after the restore. */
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
  const resumed = ImpactBench.resume({ api: benchApi, ...wholeOptions, walls: first.walls }, first.snapshot());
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
  {
    speed,
    gap,
    massKg = 1100,
    driven = false,
    personZ = 0,
  }: {
    readonly speed: number;
    readonly personZ?: number;
    readonly gap: number;
    readonly massKg?: number;
    readonly driven?: boolean;
  },
) =>
  bench.addBuild(id, {
    massKg,
    boxes: [{ min: [-0.85, 0, -2.1], max: [0.85, to - from, 2.1] }],
    position: [0, from + 0.001, personZ - (0.3 + gap + 2.1)],
    velocity: [0, 0, speed],
    driven,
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
 * steps a trap released on, each strike by build and episode in order, and the steps a squeeze was pressed and crushed on.
 * `struckBeforeSave` is how many of the decisive strikes the first harness had logged when
 * it was saved, which says where the save fell among them.
 */
const decisionsAcrossSave = (scene: Scene, at: number | undefined) => {
  const released: number[] = [];
  const options = { onRelease: (_id: string, step: number) => released.push(step) };
  let bench = scene.make(options);
  const logged = (from: ImpactBench) =>
    from.layer.records
      .filter(({ kind }) => kind === 'strike' || kind === 'press' || kind === 'crush')
      .map(({ kind, buildId, episode, step }) => ({ kind, buildId, episode, step }));
  const before: ReturnType<typeof logged> = [];
  if (at !== undefined) {
    run(bench, scene, at);
    before.push(...logged(bench));
    bench = ImpactBench.resume({ api: benchApi, ...options, walls: bench.walls }, bench.snapshot());
  }
  run(bench, scene, TOTAL);
  const records = [...before, ...logged(bench)];
  // A freed person is touched again by builds still creeping at it: only the strikes up to the release are decisions.
  const decisive = ({ step }: { step: number }) => step <= (released[0] ?? Number.POSITIVE_INFINITY);
  const strikes = records.filter(({ kind }) => kind === 'strike').filter(decisive);
  const applied = (kind: 'press' | 'crush') =>
    records.filter((record) => record.kind === kind).map(({ buildId, episode, step }) => ({ buildId, episode, step }));
  return {
    released,
    strikes: strikes.map(({ buildId, episode }) => ({ buildId, episode })),
    pressed: applied('press'),
    crushes: applied('crush'),
    struckBeforeSave: before.filter(({ kind }) => kind === 'strike').filter(decisive).length,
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

  describe('builds squeezing a trapped person against a wall', () => {
    // The person stands against the face of the wall's first cell, clear of it. Each build keeps closing at a pace the
    // wall will not let it keep, so its strike window stays open past the step it began and the period it joins waits,
    // with the compression the squeeze reads, on every window that joins it.
    const WallFaceMetres = 0.5;
    const PersonHalfDepthMetres = 0.3;
    const ClearanceMetres = 0.0001;
    const personZ = WallFaceMetres - PersonHalfDepthMetres - ClearanceMetres;

    interface Squeezer {
      readonly band: readonly [number, number];
      readonly massKg: number;
      /** How far the build starts from the person, which sets the tick its window opens on. */
      readonly gap: number;
    }
    const Heavy = 8600;
    const Light = 1100;

    const squeeze = (squeezers: readonly Squeezer[]): Scene => ({
      ids: ['a'],
      make: (options) => {
        const bench = benchOf({
          ...options,
          walls: [{ min: [-40, 0, WallFaceMetres / BENCH_BLOCK], max: [40, 12, 20], inSolver: true }],
        });
        for (const [index, { band, massKg, gap }] of squeezers.entries()) {
          inBand(bench, index + 1, band, { speed: 0.5, gap, massKg, driven: true, personZ });
        }
        bench.addPerson('a', [0, 0, personZ / BENCH_BLOCK]);
        trapAtStart(bench, 'a');
        return bench;
      },
    });
    const two = squeeze([
      { band: LOW, massKg: Heavy, gap: 0.01 },
      { band: HIGH, massKg: Heavy, gap: 0.01 },
    ]);
    const weakAndStrong = squeeze([
      { band: LOW, massKg: Light, gap: 0.01 },
      { band: HIGH, massKg: Heavy, gap: 0.01 },
    ]);
    const rolling = squeeze([
      { band: LOW, massKg: Heavy, gap: 0.01 },
      { band: MIDDLE, massKg: Heavy, gap: 0.02 },
      { band: HIGH, massKg: Heavy, gap: 0.03 },
    ]);

    /** The layer's saved state after every tick of the whole run while the person lives. */
    const ticksOf = (scene: Scene) => {
      const bench = scene.make({});
      const saved: {
        tick: number;
        open: number[];
        period: Pressure['period'];
        waiting: Pressure['records'];
      }[] = [];
      while (bench.tick < TOTAL && bench.layer.state().participants.length > 0) {
        scene.script?.(bench);
        bench.step();
        const state = bench.layer.state();
        saved.push({
          tick: bench.tick,
          open: state.episodes.episodes.filter(({ window }) => window).map(({ buildId }) => buildId),
          period: state.participants[0]?.pressure.period ?? null,
          waiting: state.participants[0]?.pressure.records ?? [],
        });
      }
      return saved;
    };
    /** The ticks the period waits, from the first to the last. */
    const squeezeTicks = (scene: Scene) => ticksOf(scene).filter(({ period }) => period !== null);

    /** The decisions of the whole run, and of the run saved after each tick of the squeeze, which must be the same. */
    const decidedAcrossSaves = (scene: Scene, ticks: readonly number[]) => {
      const { struckBeforeSave: _unused, ...whole } = decisionsAcrossSave(scene, undefined);
      const saved = ticks.map((at) => {
        const { struckBeforeSave: _, ...across } = decisionsAcrossSave(scene, at);
        return { at, across };
      });
      return { whole, saved };
    };

    const rowsOf = (waiting: readonly { readonly rows: readonly unknown[] }[]) =>
      waiting.map(({ rows }) => rows.length);

    it('holds both strike windows open under one period whose pressure rows wait and grow with the squeeze', () => {
      const ticks = squeezeTicks(two);
      expect(
        ticks.filter(({ open }) => open.length === 2).length,
        'both windows are open for more than one tick',
      ).toBeGreaterThan(1);
      for (const { period } of ticks) {
        expect(period?.windows, 'one period names both windows').toHaveLength(2);
      }
      const rows = ticks.flatMap(({ waiting }) => rowsOf(waiting));
      expect(rows.length, 'rows wait on the period').toBeGreaterThan(1);
      expect(rows, 'a row is added each tick').toEqual(rows.map((_, index) => rows[0]! + index));
    });

    it('rolls its windows from three builds into one waiting record, each joining the period the last left', () => {
      const ticks = squeezeTicks(rolling);
      const joined = (build: number) => ticks.findIndex(({ open }) => open.includes(build));
      expect(joined(1), 'the first build opens a window before the second').toBeLessThan(joined(2));
      expect(joined(2), 'the second opens before the third').toBeLessThan(joined(3));
      const first = ticks[joined(3)]!;
      expect(first.period?.windows, 'the third window joins a period of three').toHaveLength(3);
      expect(first.open, 'the first build has closed by then').not.toContain(1);
      expect(first.waiting, 'it joins the record already waiting').toHaveLength(1);
      expect(first.waiting[0]!.rows.length, 'with the rows of the ticks before it').toBeGreaterThan(
        ticks[joined(2)]!.waiting[0]!.rows.length,
      );
      const rows = ticks.flatMap(({ waiting }) => rowsOf(waiting));
      expect(rows, 'a row is added each tick').toEqual(rows.map((_, index) => rows[0]! + index));
    });

    it('has the weak window closed and the strong one still open and waiting, between their closures', () => {
      const ticks = squeezeTicks(weakAndStrong);
      const both = ticks.findIndex(({ open }) => open.length === 2);
      const strongOnly = ticks.findIndex(({ open }) => open.length === 1 && open[0] === 2);
      expect(both, 'both windows are open first').toBeGreaterThanOrEqual(0);
      expect(strongOnly, 'the weak one closes while the strong one stays open').toBeGreaterThan(both);
      expect(ticks[strongOnly]!.waiting, 'a record waits on both').toHaveLength(1);
      expect(ticks[strongOnly]!.period?.windows).toHaveLength(2);
    });

    it.each([
      ['two heavy builds', two],
      ['three rolling builds', rolling],
      ['a weak and a strong build', weakAndStrong],
    ])('carries %s through as one whether or not it is saved while their windows wait', (_name, scene) => {
      const ticks = squeezeTicks(scene);
      for (let at = ticks[0]!.tick - 1; at <= ticks.at(-1)!.tick; at += 1) {
        expect(restoredAt(scene, at), `restored after tick ${at}`).toEqual([]);
      }
    });

    it.each([
      ['two heavy builds', two],
      ['three rolling builds', rolling],
      ['a weak and a strong build', weakAndStrong],
    ])('releases, presses and crushes as one for %s whether or not it is saved during the squeeze', (_name, scene) => {
      const ticks = squeezeTicks(scene);
      const saves = ticks.map(({ tick }) => tick);
      const { whole, saved } = decidedAcrossSaves(scene, [saves[0]! - 1, ...saves]);
      expect(whole.crushes, 'the squeeze crushes it').not.toEqual([]);
      for (const { at, across } of saved) {
        expect(across, `saved after tick ${at}`).toEqual(whole);
      }
    });
  });
});
