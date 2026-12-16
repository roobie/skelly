import { describe, expect, it } from 'vitest';
import { contactVelocity, decayedContact, MIN_GROUND_DECELERATION } from '../src/core/vehicleImpactCarry.ts';

const DT = 1 / 60;
const speedOf = (velocity: readonly number[] | undefined): number =>
  velocity ? Math.sqrt(velocity[0]! ** 2 + velocity[2]! ** 2) : 0;

describe('the contact velocity', () => {
  it("is the solved horizontal velocity less the participant's own locomotion, and never vertical", () => {
    expect(contactVelocity([5, 9, 7], [1, 0, 2])).toEqual([4, 0, 5]);
  });

  it('loses the ground deceleration each grounded step along its direction, then rests', () => {
    let velocity: readonly number[] | undefined = [0, 0, 20];
    let steps = 0;
    while (velocity && steps < 10_000) {
      const before = speedOf(velocity);
      velocity = decayedContact(velocity as [number, number, number], MIN_GROUND_DECELERATION, DT, true);
      if (velocity) {
        expect(before - speedOf(velocity)).toBeCloseTo(MIN_GROUND_DECELERATION * DT, 9);
        expect(velocity[0]).toBe(0);
      }
      steps += 1;
    }
    expect(velocity).toBeUndefined();
    expect(steps).toBeGreaterThan(1);
  });

  it('keeps its direction while it decays', () => {
    const decayed = decayedContact([3, 0, 4], MIN_GROUND_DECELERATION, DT, true)!;
    expect(decayed[0]! / decayed[2]!).toBeCloseTo(3 / 4, 12);
  });

  it('is kept by a body in the air, which is not decelerated by the ground', () => {
    expect(decayedContact([0, 0, 10], MIN_GROUND_DECELERATION, DT, false)).toEqual([0, 0, 10]);
  });

  it('rests at once below one step of drag', () => {
    expect(
      decayedContact([0, 0, MIN_GROUND_DECELERATION * DT * 0.5], MIN_GROUND_DECELERATION, DT, true),
    ).toBeUndefined();
  });
});
