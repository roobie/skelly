import { BUILD_BOUND } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { benchOf, driveAt, HATCHBACK, loadRapier, speedOf } from './impactBenchSupport.ts';

/**
 * The reach decision and the speed hold on the bench's bare vehicle world: who is in the solve, and how fast a build near
 * them may move. The numbers asserted are properties, never tuned values.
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
