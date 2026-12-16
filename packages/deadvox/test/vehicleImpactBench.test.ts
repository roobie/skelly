import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_TUNING, type Wall } from '../src/debug/driveSpike/impactBench.ts';
import { benchOf, driveAt, HATCHBACK, loadRapier, speedOf, TRUCK } from './impactBenchSupport.ts';

/**
 * The impact layer on the bench's bare vehicle world: a rigid build and people, stepped as the game steps. The numbers
 * asserted are properties (who slows whom, what is released, what overlaps), never tuned values.
 */

beforeAll(loadRapier);

const STAGGER = BENCH_TUNING.exchangeThreshold;

/** Steps until `done`, at most `limit`. */
const runUntil = (bench: ReturnType<typeof benchOf>, done: () => boolean, limit = 400): void => {
  for (let index = 0; index < limit && !done(); index += 1) {
    bench.step();
  }
};

const stood = (bench: ReturnType<typeof benchOf>, id: string) => bench.layer.bodyOf(id)!;

describe('strikes', () => {
  it('lets mass decide: a build slows more against a heavy participant, which takes the smaller exchange', () => {
    const outcome = (personKg: number) => {
      const bench = benchOf();
      driveAt(bench, HATCHBACK, 15);
      bench.addPerson('a', [0, 0, 0], [0, 0, 0], personKg);
      bench.run(60);
      const strike = bench.layer.records.find(({ kind }) => kind === 'strike')!;
      return { exchange: strike.exchangeSpeed, build: speedOf(bench) };
    };
    const light = outcome(60);
    const heavy = outcome(900);
    expect(light.exchange).toBeGreaterThan(heavy.exchange * 1.2);
    expect(heavy.build).toBeLessThan(light.build * 0.8);
  });

  it('measures one strike per episode and sums nothing past its window for a prolonged gentle push', () => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, 1.2, 1);
    bench.addPerson('a', [0, 0, 0]);
    bench.run(200);
    bench.layer.retire('a');
    const strikes = bench.layer.records.filter(({ kind }) => kind === 'strike');
    expect(strikes.length).toBeGreaterThan(0);
    expect(new Set(strikes.map(({ episode }) => episode)).size).toBe(1);
    for (const { exchangeSpeed } of strikes) {
      expect(exchangeSpeed).toBeLessThan(STAGGER);
    }
    expect(bench.layer.records.some(({ kind }) => kind === 'shove')).toBe(true);
  });

  it('records the same stream whatever order the solver enumerates its contacts in', () => {
    const run = (order: (<T>(items: T[]) => T[]) | undefined) => {
      const bench = benchOf(order ? { observationOrder: order } : {});
      bench.addBuild(1, { ...HATCHBACK, position: [0, 0.351, -3.2], velocity: [0, 0, 6] });
      bench.addBuild(2, { ...HATCHBACK, position: [0, 0.351, 3.2], velocity: [0, 0, -6] });
      bench.addPerson('a', [0, 0, 0]);
      bench.run(60);
      return JSON.stringify(bench.layer.records);
    };
    const forward = run(undefined);
    expect(forward).not.toBe('[]');
    expect(run((items) => [...items].reverse())).toBe(forward);
  });

  it('does not injure, stagger or release for a participant only falling and landing', () => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, 0.5, 6);
    bench.addPerson('a', [0, 6, 0]);
    bench.run(120);
    expect(bench.layer.records.filter(({ exchangeSpeed }) => exchangeSpeed >= STAGGER)).toEqual([]);
  });
});

describe('a gentle contact while a participant falls or lands', () => {
  it.each([
    { name: 'falling past the hull', height: 3, gap: 0.3 },
    { name: 'landing against the hull', height: 0.5, gap: 0.1 },
  ])('does not injure, stagger or release for a participant $name', ({ height, gap }) => {
    const bench = benchOf();
    driveAt(bench, HATCHBACK, 0.5, gap);
    bench.addPerson('a', [0, height, 0]);
    bench.run(120);
    expect(bench.layer.records, 'the build touched the person').not.toEqual([]);
    expect(bench.layer.records.filter(({ exchangeSpeed }) => exchangeSpeed >= STAGGER)).toEqual([]);
  });
});

describe('movement clock', () => {
  it('moves a handed-back participant over the whole interval once, whoever moved it before', () => {
    const walk = (viaVehicleWorld: boolean) => {
      const bench = benchOf();
      bench.addPerson('a', [0, 0, 0], [0, 0, 2]);
      if (viaVehicleWorld) {
        bench.run(10);
      } else {
        bench.layer.handBack('a', 10);
      }
      bench.layer.handBack('a', 25);
      return bench.layer.bodyOf('a')!.pos[2];
    };
    expect(walk(true)).toBe(walk(false));
  });
});

/** A wall of `thickness` blocks across the way at `z` blocks, which only the engine knows when `inSolver` is false. */
const wallAt = (z: number, thickness: number, inSolver: boolean, high = 6): Wall => ({
  min: [-40, 0, z],
  max: [40, high, z + thickness],
  inSolver,
});

describe('compression', () => {
  const personAtWall = (inSolver: boolean, wallThickness = 1) => {
    const bench = benchOf({ walls: [wallAt(2, wallThickness, inSolver)] });
    driveAt(bench, { ...TRUCK, driven: true }, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    return bench;
  };

  it('does not crush for a free hit with nothing behind the participant', () => {
    const bench = benchOf();
    driveAt(bench, TRUCK, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    bench.run(120);
    expect(bench.layer.records.some(({ kind }) => kind === 'strike')).toBe(true);
    expect(bench.layer.records.some(({ kind }) => kind === 'crush')).toBe(false);
    expect(bench.layer.alive('a')).toBe(true);
  });

  it('presses and crushes against a wall only the engine knows, as against one the solver has', () => {
    for (const inSolver of [true, false]) {
      const bench = personAtWall(inSolver);
      runUntil(bench, () => !bench.layer.alive('a'), 200);
      expect(
        bench.layer.records.some(({ kind }) => kind === 'crush'),
        `inSolver ${inSolver}`,
      ).toBe(true);
    }
  });
});

describe('the joint fallback', () => {
  /** A wall too thick for the solve to be given as obstructions, which only the engine knows. */
  const wallFront = 2;
  const thickWall = [wallAt(wallFront, 20, false, 12)];

  it('holds the build where it was while the participant is blocked, and keeps the participant out of the wall', () => {
    const bench = benchOf({ walls: thickWall });
    driveAt(bench, TRUCK, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    const frontOf = () => {
      const build = bench.layer.builds.get(1)!;
      return build.body.translation().z + build.colliders[0]!.half[2];
    };
    let held = 0;
    for (let index = 0; index < 120; index += 1) {
      const before = frontOf();
      bench.step();
      const person = stood(bench, 'a');
      expect(person.pos[2] + person.halfWidth).toBeLessThanOrEqual(wallFront + 1e-6 + 0.011);
      if (bench.layer.counts.fallbacks > 0) {
        held += 1;
        expect(frontOf()).toBeCloseTo(before, 6);
      }
    }
    expect(held).toBeGreaterThan(0);
  });
});

describe('restraints', () => {
  const held = (speed: number, released: string[]) => {
    const bench = benchOf({ onRelease: (id) => released.push(id) });
    driveAt(bench, HATCHBACK, speed, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    runUntil(bench, () => bench.layer.counts.proxies > 0, 60);
    bench.layer.hold('a');
    bench.run(120);
    return bench;
  };

  it('releases a restrained participant for a strong hit, and holds it through a weak one', () => {
    const strong: string[] = [];
    const weak: string[] = [];
    held(14, strong);
    held(0.6, weak);
    expect(strong).toEqual(['a']);
    expect(weak).toEqual([]);
  });

  it('keeps a released participant alive when only the anchor opposed the hit', () => {
    const bench = held(14, []);
    expect(bench.layer.alive('a')).toBe(true);
  });
});

describe('bounds', () => {
  it('keeps the solve, the obstructions and the episodes within their bounds in every step', () => {
    const bench = benchOf({ walls: [wallAt(2, 1, false)] });
    driveAt(bench, TRUCK, 8, 4);
    bench.addPerson('a', [0, 0, 1.2]);
    for (let index = 0; index < 100; index += 1) {
      bench.step();
      expect(bench.layer.counts.solves).toBeLessThanOrEqual(3);
      expect(bench.layer.counts.obstructions).toBeLessThanOrEqual(64);
      expect(bench.layer.counts.episodes).toBeLessThanOrEqual(256);
    }
  });
});
