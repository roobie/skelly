import { describe, expect, it } from 'vitest';
import { type SteeredWheel, steeringOf, type WheelHeading } from '../src/core/vehicleSteering.ts';

const HALF_TRACK = 0.8;

/** Wheels on each side at the given stations, far side (the left) first; the stations in `steered` steer. */
const wheelsAt = (stations: readonly number[], steered: readonly number[]): SteeredWheel[] =>
  stations.flatMap((z) =>
    [HALF_TRACK, -HALF_TRACK].map((x) => ({ axle: [x, 0.3, z] as const, steered: steered.includes(z) })),
  );

/** Where along the build a wheel's axle line crosses the line `x` to the left of the centreline. */
const axleLineAt = ({ axle }: SteeredWheel, { sin, cos }: WheelHeading, x: number): number =>
  axle[2] - ((x - axle[0]) * sin) / cos;

const LEFT_TURN = 0.4;

describe('Ackermann steering', () => {
  it('points every steered wheel square to one turn centre abreast of the unsteered axle', () => {
    const wheels = wheelsAt([1.4, -1.2], [1.4]);
    const headings = steeringOf(wheels)(LEFT_TURN);
    const wheelbase = 1.4 - -1.2;
    const centre = wheelbase / LEFT_TURN;
    for (const index of [0, 1]) {
      expect(axleLineAt(wheels[index]!, headings[index]!, centre)).toBeCloseTo(-1.2, 9);
    }
  });

  it('turns the inner wheel further than the outer, either way', () => {
    const steering = steeringOf(wheelsAt([1.4, -1.2], [1.4]));
    const [left, right] = steering(LEFT_TURN);
    expect(left!.sin).toBeGreaterThan(right!.sin);
    expect(right!.sin).toBeGreaterThan(0);
    const [leftOnRightTurn, rightOnRightTurn] = steering(-LEFT_TURN);
    expect(rightOnRightTurn!.sin).toBeCloseTo(-left!.sin, 12);
    expect(leftOnRightTurn!.sin).toBeCloseTo(-right!.sin, 12);
  });

  it('puts the turn centre abreast of the middle of a tandem, so its axles straddle it', () => {
    const wheels = wheelsAt([2, -1, -2.2], [2]);
    const headings = steeringOf(wheels)(LEFT_TURN);
    const crossing = axleLineAt(wheels[0]!, headings[0]!, (2 - -1.6) / LEFT_TURN);
    expect(crossing).toBeCloseTo(-1.6, 9);
    expect(crossing).toBeLessThan(-1);
    expect(crossing).toBeGreaterThan(-2.2);
  });

  it('leaves unsteered wheels straight and steered wheels straight for no steer', () => {
    const steering = steeringOf(wheelsAt([1.4, -1.2], [1.4]));
    expect(steering(LEFT_TURN).slice(2)).toEqual([
      { sin: 0, cos: 1 },
      { sin: 0, cos: 1 },
    ]);
    expect(steering(0)).toEqual(steering(LEFT_TURN).map(() => ({ sin: 0, cos: 1 })));
  });

  it('steers a rear-steered build about its front axle, the wheels turning away from the turn', () => {
    const wheels = wheelsAt([1.4, -1.2], [-1.2]);
    const headings = steeringOf(wheels)(LEFT_TURN);
    // The asked angle is the wheels' own, so a rear wheel asked left swings the tail right and the build turns right.
    const centre = (-1.2 - 1.4) / LEFT_TURN;
    for (const index of [2, 3]) {
      expect(headings[index]!.sin).toBeGreaterThan(0);
      expect(axleLineAt(wheels[index]!, headings[index]!, centre)).toBeCloseTo(1.4, 9);
    }
  });

  it('turns every wheel alike on a build with no unsteered wheel to turn about', () => {
    const [front, , rear] = steeringOf(wheelsAt([1.4, -1.2], [1.4, -1.2]))(LEFT_TURN);
    expect(front!.sin / front!.cos).toBeCloseTo(LEFT_TURN, 12);
    expect(rear).toEqual(front);
  });
});
