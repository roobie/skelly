import { describe, expect, it } from 'vitest';
import { MovementClock } from '../src/core/vehicleImpactClock.ts';

describe('MovementClock', () => {
  it('moves each interval exactly once, whichever rates the owners run at', () => {
    const clock = new MovementClock(0);
    const moved: [number, number][] = [];
    for (const to of [4, 4, 5, 9, 8, 12]) {
      clock.advanceTo(to, (from, until) => moved.push([from, until]));
    }
    expect(moved).toEqual([
      [0, 4],
      [4, 5],
      [5, 9],
      [9, 12],
    ]);
  });
});
