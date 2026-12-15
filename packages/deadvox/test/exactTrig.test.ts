import { describe, expect, it } from 'vitest';
import { atan2Of, sinCosOf } from '../src/debug/driveSpike/exactTrig.ts';

/** Exact trigonometry is only worth having if it is the same function the engine approximates, so compare to it. */
const TOLERANCE = 1e-14;
const ANGLES = [-100, -7, -Math.PI, -1.3, -0.2, 0, 0.001, 0.4, Math.PI / 2, 2.9, 6.5, 250];
const POINTS = [-3, -1, -0.2, 0, 0.5, 1, 4].flatMap((x) => [-2, -0.5, 0, 0.3, 1, 5].map((y) => [y, x] as const));

describe('exactTrig', () => {
  it.each(ANGLES)('sinCosOf(%d) agrees with the engine to the last digits', (angle) => {
    const { sin, cos } = sinCosOf(angle);
    expect(Math.abs(sin - Math.sin(angle))).toBeLessThan(TOLERANCE * Math.max(1, Math.abs(angle) / 10));
    expect(Math.abs(cos - Math.cos(angle))).toBeLessThan(TOLERANCE * Math.max(1, Math.abs(angle) / 10));
  });

  it('atan2Of agrees with the engine in every quadrant and on the axes', () => {
    for (const [y, x] of POINTS) {
      expect(Math.abs(atan2Of(y, x) - Math.atan2(y, x)), `atan2(${y}, ${x})`).toBeLessThan(TOLERANCE);
    }
  });
});
