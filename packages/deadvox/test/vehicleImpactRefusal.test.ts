import { beforeAll, describe, expect, it } from 'vitest';
import type { ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import { benchOf, driveAt, loadRapier, TRUCK } from './impactBenchSupport.ts';

/**
 * The refusal of compressed groups on the bench: a person pressed between a build and a wall is crushed when alone, and
 * when another person touches them the whole group's step goes to the engine instead, so nobody is crushed in slice 1.
 */

beforeAll(loadRapier);

const STEPS = 150;
/** Half the people's width plus the release distance: close enough to touch, with no impulse between them. */
const NEXT_TO = 1.2 + 0.04;
const FAR = 4;
/** Fast enough that one step of the squeeze, read alone, is over the tolerance. */
const SPEED = 14;

/** A wall the solver has, so the squeeze is read from the solve itself. */
const pinnedBeside = (gap: number | undefined): ImpactBench => {
  const bench = benchOf({ walls: [{ min: [-40, 0, 2], max: [40, 12, 22], inSolver: true }] });
  driveAt(bench, TRUCK, SPEED, 4);
  bench.addPerson('a', [0, 0, 1.2]);
  if (gap !== undefined) {
    bench.addPerson('b', [gap, 0, 1.2]);
  }
  return bench;
};

const crushed = (bench: ImpactBench, id: string) =>
  bench.layer.records.some(({ kind, participantId }) => kind === 'crush' && participantId === id);

const run = (bench: ImpactBench) => {
  let fallbacks = 0;
  for (let step = 0; step < STEPS; step += 1) {
    bench.step();
    fallbacks += bench.layer.counts.fallbacks;
  }
  return fallbacks;
};

describe('refusal of a compressed group', () => {
  it('crushes a person pressed against a wall alone', () => {
    const bench = pinnedBeside(undefined);
    run(bench);
    expect(crushed(bench, 'a')).toBe(true);
  });

  it('refuses a person pressed against a wall as a group when another person touches them with no impulse between them', () => {
    const bench = pinnedBeside(NEXT_TO);
    expect(run(bench), 'the group takes the joint fallback').toBeGreaterThan(0);
    expect(crushed(bench, 'a'), 'a refused step is not read as a squeeze').toBe(false);
    expect(crushed(bench, 'b')).toBe(false);
  });

  it('does not group people apart, so each is its own case', () => {
    const bench = pinnedBeside(FAR);
    run(bench);
    expect(crushed(bench, 'a')).toBe(true);
  });
});
