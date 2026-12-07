import { describe, expect, it } from 'vitest';
import type { VehicleTyre } from '../src/core/schema.ts';
import { tyreForce, tyreSlip } from '../src/core/vehicleTyres.ts';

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
