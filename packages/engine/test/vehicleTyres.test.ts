import { describe, expect, it } from 'vitest';
import type { VehicleTyre } from '../src/core/schema.ts';
import { creepPush, creepRecovery, NO_CREEP, tyreCreep, tyreForce, tyreSlip } from '../src/core/vehicleTyres.ts';
import { wheelStep } from '../src/core/vehicleWheel.ts';

const TYRE: VehicleTyre = {
  longitudinal: { friction: 1.2, peakSlip: 0.1, relaxationMetres: 0.3 },
  lateral: { friction: 0.9, peakSlip: 0.2, relaxationMetres: 0.4 },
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

/** A body on one locked tyre after a step: how fast it moves, how far it has moved, and the work the tyre did on it. */
interface Stepped {
  readonly speed: number;
  readonly moved: number;
  readonly tyreWork: number;
}

/** A wheel its brakes lock. */
const LOCKED = { wheel: { rate: 0, inertia: 1, radiusMetres: 0.3 }, torques: { drive: 0, held: 1e9 } };

/**
 * A body on one locked tyre under a `pull` along the tyre that changes with time, stepped at `step` as a contact model
 * steps it: the tyre pushes by no more than stops the motion it answers, with its strained tread's push on top, then
 * the pull acts and the body moves.
 */
const pulled = (pull: (seconds: number) => number, seconds: number, step = STEP): Stepped[] => {
  let [speed, moved, creep] = [0, 0, NO_CREEP];
  const steps: Stepped[] = [];
  for (let index = 1; index <= Math.round(seconds / step); index++) {
    creep = tyreCreep(TYRE, creep, { along: speed, across: 0, surface: 0 }, step);
    const answered = speed + creepRecovery(TYRE, creep).along;
    const { impulse } = wheelStep(LOCKED.wheel, LOCKED.torques, step, {
      along: speed - (creepPush(TYRE, LOAD, creep).along * step) / MASS,
      carMassKg: MASS,
      push: (rimSpeed) => tyreForce(TYRE, LOAD, { along: answered, across: 0, surface: rimSpeed }).along,
    });
    speed += (impulse + pull(index * step) * step) / MASS;
    moved += speed * step;
    steps.push({ speed, moved, tyreWork: impulse * speed });
  }
  return steps;
};

const HELD_PULL = 0.3 * LOAD;

describe('a standing tyre', () => {
  it('holds a pull within its grip by the same strain whatever the step', () => {
    // Long enough for the slower-settling finer step to come to rest well inside the comparison's digits.
    const heldAt = (step: number) => pulled(() => HELD_PULL, 10, step).at(-1)!.moved;
    expect(heldAt(STEP)).toBeGreaterThan(0);
    expect(heldAt(STEP)).toBeLessThan(TYRE.longitudinal.peakSlip * TYRE.longitudinal.relaxationMetres);
    expect(heldAt(STEP / 2)).toBeCloseTo(heldAt(STEP), 9);
  });

  it('stands still under a pull within its grip, however long and at whatever step', () => {
    for (const step of [STEP, STEP / 2]) {
      const settled = pulled(() => HELD_PULL, 60, step).slice(Math.round(5 / step));
      expect(Math.max(...settled.map(({ speed }) => Math.abs(speed)))).toBeCloseTo(0, 6);
      expect(settled.at(-1)!.moved - settled[0]!.moved).toBeCloseTo(0, 6);
    }
  });

  it('gives the body back no more work than it took from it, from rest to rest', () => {
    const rampedUpAndDown = (seconds: number) => HELD_PULL * Math.max(0, 1 - Math.abs(seconds - 1));
    const cycle = pulled(rampedUpAndDown, 6);
    expect(Math.max(...cycle.map(({ moved }) => moved))).toBeGreaterThan(0);
    expect(Math.abs(cycle.at(-1)!.speed)).toBeCloseTo(0, 6);
    expect(cycle.reduce((sum, { tyreWork }) => sum + tyreWork, 0)).toBeLessThanOrEqual(0);
  });

  it('slides under a pull past its grip', () => {
    const slid = pulled(() => 1.5 * TYRE.longitudinal.friction * LOAD, 3);
    expect(slid.at(-1)!.moved - slid.at(-1 - Math.round(1 / STEP))!.moved).toBeGreaterThan(1);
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
    const { along, across } = creepRecovery(TYRE, creep);
    expect(tyreSlip(TYRE, { along, across, surface: 0 })).toBeCloseTo(1, 6);
    expect(tyreSlip(TYRE, { along: along * 0.9, across: across * 0.9, surface: 0 })).toBeLessThan(1);
  });
});
