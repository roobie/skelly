import { describe, expect, it } from 'vitest';
import { stanceOf } from '../src/core/vehicleStability.ts';
import type { RestingWheel } from '../src/core/vehicleWeight.ts';

/** Four wheels on a 1.5 m track and a 2.5 m wheelbase, their axles 0.4 m up on 0.4 m wheels, so the feet are at 0. */
const wheel = (x: number, z: number, radius = 0.4): RestingWheel => ({
  axle: [x, 0.4, z],
  rollingRadiusMetres: radius,
});
const FOUR = [wheel(0.75, 1.25), wheel(-0.75, 1.25), wheel(0.75, -1.25), wheel(-0.75, -1.25)];

describe('stanceOf', () => {
  it('tips a centred build sideways at half its track over its height, and fore and aft at half its wheelbase', () => {
    const stance = stanceOf(FOUR, [0, 0.75, 0]);
    expect(stance.heightMetres).toBeCloseTo(0.75);
    expect(stance.sideways).toBeCloseTo(1);
    expect(stance.noseUp).toBeCloseTo(1.25 / 0.75);
    expect(stance.noseDown).toBeCloseTo(1.25 / 0.75);
  });

  it('tips towards the side and the end its centre of mass sits nearer', () => {
    const stance = stanceOf(FOUR, [0.25, 0.5, 0.5]);
    expect(stance.leftDown).toBeCloseTo(0.5 / 0.5);
    expect(stance.rightDown).toBeCloseTo(1 / 0.5);
    expect(stance.sideways).toBeCloseTo(0.5 / 0.5);
    expect(stance.noseDown).toBeCloseTo(0.75 / 0.5);
    expect(stance.noseUp).toBeCloseTo(1.75 / 0.5);
  });

  it('reads the reach along the lean, not to the nearest edge, on a tapered stance', () => {
    // A three-wheeler with one wheel in front: leaning sideways carries the centre to a slanted edge, past the
    // nearest point on it.
    const stance = stanceOf([wheel(0, 1), wheel(0.6, -1), wheel(-0.6, -1)], [0, 0.5, -0.5]);
    expect(stance.sideways).toBeCloseTo(0.45 / 0.5);
    expect(stance.noseUp).toBeCloseTo(0.5 / 0.5);
    expect(stance.noseDown).toBeCloseTo(1.5 / 0.5);
  });

  it('stands only on the wheels that reach the ground, and measures the height from their feet', () => {
    const stance = stanceOf([...FOUR, wheel(0, 2.5, 0.2)], [0, 0.75, 0]);
    expect(stance.heightMetres).toBeCloseTo(0.75);
    expect(stance.noseDown).toBeCloseTo(1.25 / 0.75);
  });

  it('has no stance without wheels', () => {
    expect(() => stanceOf([], [0, 0.5, 0])).toThrow();
  });

  it('holds a build on a single axle up only across it', () => {
    const stance = stanceOf([wheel(0.75, 0), wheel(-0.75, 0)], [0.25, 0.5, 0]);
    expect(stance.sideways).toBeCloseTo(0.5 / 0.5);
    expect(stance.noseUp).toBe(0);
    expect(stance.noseDown).toBe(0);
  });

  it('tips sideways at once on feet in a line', () => {
    const stance = stanceOf([wheel(0, 1), wheel(0, -1)], [0, 0.5, 0.2]);
    expect(stance.sideways).toBe(0);
    expect(stance.noseUp).toBeCloseTo(1.2 / 0.5);
    expect(stance.noseDown).toBeCloseTo(0.8 / 0.5);
  });
});
