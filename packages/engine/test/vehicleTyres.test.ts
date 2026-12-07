import { describe, expect, it } from 'vitest';
import type { VehicleTyre } from '../src/core/schema.ts';
import { creepRecovery, NO_CREEP, tyreCreep, tyreForce, tyreSlip } from '../src/core/vehicleTyres.ts';

const TYRE: VehicleTyre = {
  longitudinal: { friction: 1.2, peakSlip: 0.1 },
  lateral: { friction: 0.9, peakSlip: 0.2 },
};
const LOAD = 5000;
const ROLLING = { along: 20, across: 0, surface: 20 };

describe('tyreForce', () => {
  it('pushes nothing on a tyre that rolls without slipping', () => {
    const { along, across } = tyreForce(TYRE, LOAD, ROLLING);
    expect([Math.abs(along), Math.abs(across)]).toEqual([0, 0]);
  });

  it('grows with slip below the peak and holds each direction to its friction above it', () => {
    const along = (surface: number) => tyreForce(TYRE, LOAD, { ...ROLLING, surface }).along;
    const small = along(20.5);
    const large = along(21);
    expect(small).toBeGreaterThan(0);
    expect(large).toBeGreaterThan(small);
    expect(large).toBeLessThan(TYRE.longitudinal.friction * LOAD);
    expect(along(30)).toBeCloseTo(TYRE.longitudinal.friction * LOAD, 6);
    expect(along(0)).toBeCloseTo(-TYRE.longitudinal.friction * LOAD, 6);
    const { across } = tyreForce(TYRE, LOAD, { ...ROLLING, across: 8 });
    expect(across).toBeCloseTo(-TYRE.lateral.friction * LOAD, 6);
  });

  it('pushes against a slide, and a tyre that slides sideways has less to push along with', () => {
    const slid = tyreForce(TYRE, LOAD, { ...ROLLING, across: 2 });
    expect(slid.across).toBeLessThan(0);
    const driven = tyreForce(TYRE, LOAD, { ...ROLLING, surface: 30 });
    const both = tyreForce(TYRE, LOAD, { ...ROLLING, surface: 30, across: 8 });
    expect(both.along).toBeLessThan(driven.along);
    const used =
      (both.along / (TYRE.longitudinal.friction * LOAD)) ** 2 + (both.across / (TYRE.lateral.friction * LOAD)) ** 2;
    expect(used).toBeCloseTo(1, 6);
  });

  it('does not read a tyre at rest as sliding at the first nudge', () => {
    const nudged = tyreForce(TYRE, LOAD, { along: 0, across: 0.01, surface: 0 });
    expect(Math.abs(nudged.across)).toBeLessThan(0.1 * TYRE.lateral.friction * LOAD);
  });
});

describe('tyreSlip', () => {
  const slipAt = (surface: number) => tyreSlip(TYRE, { ...ROLLING, surface });

  it('is none for a tyre that rolls, grows towards the peak, and is whole for a wheel spun or locked', () => {
    expect(tyreSlip(TYRE, ROLLING)).toBe(0);
    expect(slipAt(20.5)).toBeGreaterThan(0);
    expect(slipAt(21)).toBeGreaterThan(slipAt(20.5));
    expect(slipAt(21)).toBeLessThan(1);
    expect(tyreSlip(TYRE, { along: 0, across: 0, surface: 20 })).toBe(1);
    expect(slipAt(0)).toBe(1);
  });

  it('is whole exactly where the force has no more to give', () => {
    const grip = TYRE.longitudinal.friction * LOAD;
    const pushing = (surface: number) => tyreForce(TYRE, LOAD, { ...ROLLING, surface }).along / grip;
    expect(slipAt(21)).toBeCloseTo(pushing(21), 6);
    expect(slipAt(30)).toBeCloseTo(pushing(30), 6);
  });
});

const STEP = 1 / 60;
const MASS = LOAD / 9.81;

describe('a standing tyre', () => {
  /**
   * How far a body on one locked tyre has moved at each second under a steady `pull` along the tyre, stepped as a
   * contact model steps it: the tyre pushes by no more than stops the motion it answers, then the pull acts and the
   * body moves.
   */
  const pulled = (pull: number, seconds: number): number[] => {
    let [speed, moved, creep] = [0, 0, NO_CREEP];
    const bySecond: number[] = [];
    for (let step = 1; step <= seconds / STEP; step++) {
      creep = tyreCreep(TYRE, creep, { along: speed, across: 0, surface: 0 }, STEP);
      const answered = speed + creepRecovery(creep, STEP).along;
      const force = tyreForce(TYRE, LOAD, { along: answered, across: 0, surface: 0 }).along;
      const stopping = Math.abs(answered) * MASS;
      speed += Math.max(-stopping, Math.min(stopping, force * STEP)) / MASS;
      speed += (pull / MASS) * STEP;
      moved += speed * STEP;
      if (step % Math.round(1 / STEP) === 0) {
        bySecond.push(moved);
      }
    }
    return bySecond;
  };

  it('holds a pull within its grip where it stands, however long it stands there', () => {
    const moved = pulled(0.3 * LOAD, 30);
    expect(moved.at(-1)! - moved[4]!).toBeCloseTo(0, 6);
    expect(moved.at(-1)).toBeLessThan(0.01);
  });

  it('slides under a pull past its grip', () => {
    const moved = pulled(1.5 * TYRE.longitudinal.friction * LOAD, 3);
    expect(moved.at(-1)! - moved.at(-2)!).toBeGreaterThan(1);
  });

  it('gathers no creep along itself while it rolls freely, and gathers it across', () => {
    const crept = tyreCreep(TYRE, NO_CREEP, { along: 0.1, across: 0.1, surface: 0.1 }, STEP);
    expect(crept.along).toBe(0);
    expect(crept.across).toBeGreaterThan(0);
  });

  it('drops its creep when it moves off', () => {
    const crept = tyreCreep(TYRE, NO_CREEP, { along: 0.1, across: 0.1, surface: 0 }, STEP);
    expect(tyreCreep(TYRE, crept, { along: 5, across: 0, surface: 5 }, STEP)).toEqual(NO_CREEP);
  });

  it('strains no further than its grip peaks at, so a tyre pushed past its grip does not spring back from afar', () => {
    let creep = NO_CREEP;
    for (let step = 0; step < 600; step++) {
      creep = tyreCreep(TYRE, creep, { along: 0.2, across: 0.2, surface: 0 }, STEP);
    }
    const { along, across } = creepRecovery(creep, STEP);
    expect(tyreSlip(TYRE, { along, across, surface: 0 })).toBeCloseTo(1, 6);
    expect(tyreSlip(TYRE, { along: along * 0.9, across: across * 0.9, surface: 0 })).toBeLessThan(1);
  });
});
