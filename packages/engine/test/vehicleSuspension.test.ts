import { describe, expect, it } from 'vitest';
import type { VehicleAntiRoll, VehicleSuspension } from '../src/core/schema.ts';
import {
  type AntiRollBar,
  barDamping,
  beamPose,
  hangWheels,
  type SuspensionBeam,
  springsOf,
  suspensionOf,
} from '../src/core/vehicleSuspension.ts';

const TRACK = 1.6;
const STIFFNESS = [1000, 1000] as const;
const ANTI_ROLL: VehicleAntiRoll = { stiffnessNewtonsPerMetre: 600, dampingNewtonSimSecondsPerMetre: 40 };

const solid = (springTrackMetres: number, articulationMetres = 0.3): VehicleSuspension => ({
  kind: 'solid',
  articulationMetres,
  springTrackMetres,
});

/**
 * An axle whose wheels rest on struts, so the axle couples them through a chain of two supports: a beam axle with a
 * suspension, a crossmember with only an anti-roll bar, or a beam with both.
 */
const beamAxle = (suspension?: VehicleSuspension, antiRoll?: VehicleAntiRoll) => ({
  placed: [
    { id: 'body', supportedBy: [] },
    { id: 'axle', supportedBy: ['body'], ...(suspension ? { suspension } : {}), ...(antiRoll ? { antiRoll } : {}) },
    { id: 'strut_far', supportedBy: ['axle'] },
    { id: 'strut_near', supportedBy: ['axle'] },
    { id: 'wheel_far', supportedBy: ['strut_far'] },
    { id: 'wheel_near', supportedBy: ['strut_near'] },
  ],
  wheels: [
    { fittingId: 'wheel_far', axle: [TRACK / 2, 0.4, 1] as const },
    { fittingId: 'wheel_near', axle: [-TRACK / 2, 0.4, 1] as const },
  ],
});

const beamOf = (suspension: VehicleSuspension): SuspensionBeam => {
  const { placed, wheels } = beamAxle(suspension);
  const { beams, issues } = suspensionOf(placed, wheels);
  if (issues.length > 0 || beams.length !== 1) {
    throw new Error(`The axle fixture reads as ${beams.length} beams: ${issues.join('; ')}`);
  }
  return beams[0]!;
};

/** The bar a crossmember with `antiRoll` makes of the axle fixture's wheels. */
const barOf = (antiRoll: VehicleAntiRoll): AntiRollBar => {
  const { placed, wheels } = beamAxle(undefined, antiRoll);
  const { bars, issues } = suspensionOf(placed, wheels);
  if (issues.length > 0 || bars.length !== 1) {
    throw new Error(`The crossmember fixture reads as ${bars.length} bars: ${issues.join('; ')}`);
  }
  return bars[0]!;
};

const loadsOn = (
  beams: readonly SuspensionBeam[],
  grounds: readonly (number | undefined)[],
  bars: readonly AntiRollBar[] = [],
) => hangWheels({ beams, bars }, grounds, STIFFNESS).map(({ press }) => press);

const PEAK = 1000;

/** What the test bar's damping adds to each of two wheels compressing at `rates`, each pressing with `forces`. */
const dampedOn = (
  rates: readonly (number | undefined)[],
  forces: readonly number[] = [PEAK / 2, PEAK / 2],
  peak = PEAK,
) =>
  barDamping(
    [barOf(ANTI_ROLL)],
    rates.map((compressing, index) => ({ compressing, force: forces[index]!, peak })),
  );

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

describe('reading suspension from the support chain', () => {
  it('couples the two wheels a solid axle carries through their struts, and the struts ride it', () => {
    const beam = beamOf(solid(1));
    expect([...beam.ends].sort()).toEqual([0, 1]);
    expect([...beam.riders].sort()).toEqual(['strut_far', 'strut_near']);
  });

  it('leaves a wheel on no suspension part, or one left alone on an axle, on its own spring', () => {
    const { placed, wheels } = beamAxle(solid(1));
    expect(suspensionOf(placed.slice(0, 1), wheels).beams).toEqual([]);
    const stripped = suspensionOf(
      placed.filter(({ id }) => id !== 'wheel_near'),
      wheels.slice(0, 1),
    );
    expect(stripped.beams).toEqual([]);
    expect(stripped.issues).toHaveLength(1);
  });

  it('reports a wheel resting on two suspension parts and couples it to neither', () => {
    const { placed, wheels } = beamAxle(solid(1));
    const doubled = placed.map((fitting) =>
      fitting.id === 'strut_far' ? { ...fitting, suspension: solid(1) } : fitting,
    );
    const { beams, issues } = suspensionOf(doubled, wheels);
    expect(beams).toEqual([]);
    expect(issues.some((issue) => issue.includes('wheel_far'))).toBe(true);
  });

  it('reports a solid axle whose springs stand wider than its wheels and couples nothing on it', () => {
    const { placed, wheels } = beamAxle(solid(TRACK + 0.1));
    const { beams, issues } = suspensionOf(placed, wheels);
    expect(beams).toEqual([]);
    expect(issues).toHaveLength(1);
  });

  const bogieTruck = (wheelX: number) => {
    const bogie: VehicleSuspension = { kind: 'bogie', articulationMetres: 0.3, pivot: [0, 0.6, -2] };
    const axles = [-1.4, -2.6];
    const placed = [
      { id: 'chassis', supportedBy: [] },
      { id: 'bogie', supportedBy: ['chassis'], suspension: bogie },
      ...axles.map((_, index) => ({ id: `axle_${index}`, supportedBy: ['bogie'] })),
      ...axles.flatMap((_, index) =>
        ['near', 'far'].map((side) => ({ id: `wheel_${index}_${side}`, supportedBy: [`axle_${index}`] })),
      ),
    ];
    const wheels = axles.flatMap((z, index) =>
      [-1, 1].map((side) => ({
        fittingId: `wheel_${index}_${side < 0 ? 'near' : 'far'}`,
        axle: [side * wheelX, 0.5, z] as const,
      })),
    );
    return { axles, placed, wheels };
  };

  it('makes a bogie one beam on each side, from the wheel ahead of its pivot to the one behind', () => {
    const { axles, placed, wheels } = bogieTruck(1);
    const { beams, issues } = suspensionOf(placed, wheels);
    expect(issues).toEqual([]);
    expect(beams.map(({ ends }) => ends.map((index) => wheels[index]!.axle[2]))).toEqual([axles, axles]);
    expect(beams.every(({ riders }) => riders.includes('axle_0') && riders.includes('axle_1'))).toBe(true);
  });

  it('reports a bogie with a wheel on its pivot’s line, on neither side, and couples nothing on it', () => {
    const { placed, wheels } = bogieTruck(0);
    const { beams, issues } = suspensionOf(placed, wheels);
    expect(beams).toEqual([]);
    expect(issues).toHaveLength(1);
  });
});

describe('a solid axle', () => {
  it('with equally stiff springs at the wheels presses each wheel as a spring of its own would', () => {
    const beam = beamOf(solid(TRACK));
    const grounds = [0.12, 0.03];
    expect(loadsOn([beam], grounds)).toEqual(loadsOn([], grounds));
  });

  it('with its springs inboard shares crossed ground more evenly and keeps the low wheel down past its rest length', () => {
    const beam = beamOf(solid(TRACK / 2));
    const [high, low] = loadsOn([beam], [0.12, -0.02]);
    const [alone] = loadsOn([], [0.12, -0.02]);
    expect(low).toBeGreaterThan(0);
    expect(high).toBeLessThan(alone!);
    expect(hangWheels({ beams: [], bars: [] }, [0.12, -0.02], STIFFNESS)[1]!.touching).toBe(false);
  });

  it('hangs the lower wheel once the ground differs by more than the articulation, the beam at its limit', () => {
    const limit = 0.1;
    const beam = beamOf(solid(TRACK / 2, limit));
    const [up, down] = hangWheels({ beams: [beam], bars: [] }, [0.2, 0], STIFFNESS);
    expect(up!.touching).toBe(true);
    expect(down!.touching).toBe(false);
    expect(down!.press).toBe(0);
    expect(up!.compression - down!.compression).toBeLessThanOrEqual(limit);
    expect(down!.compression).toBeGreaterThan(0);
  });

  it('is posed through both hubs', () => {
    const beam = beamOf(solid(TRACK / 2));
    const heights = [0.1, -0.06];
    const { lift, slope } = beamPose(beam, heights);
    for (const [end, offset] of beam.ends.map((index, at) => [index, beam.offsets[at]!] as const)) {
      expect(lift + slope * offset).toBeCloseTo(heights[end]!, 12);
    }
  });
});

describe('a bogie', () => {
  const beamAbout = (front: number, back: number): SuspensionBeam => ({
    kind: 'bogie',
    fittingId: 'bogie',
    ends: [0, 1],
    along: 2,
    pivot: [0, 0, 0],
    offsets: [front, -back],
    articulationMetres: 0.3,
    twistShare: 0,
    riders: [],
  });

  it('shares its load between its axles by their levers about the pivot, however the ground tilts it', () => {
    const beam = beamAbout(0.4, 0.8);
    for (const grounds of [
      [0.05, 0.05],
      [0.2, 0.01],
      [0.01, 0.2],
    ]) {
      const [front, back] = loadsOn([beam], grounds);
      expect(front).toBeGreaterThan(0);
      expect(back).toBeGreaterThan(0);
      expect(front! * 0.4).toBeCloseTo(back! * 0.8, 9);
    }
  });

  it('carries on its front axle alone when the back one has no ground and the beam tips to its limit', () => {
    const beam = beamAbout(0.6, 0.6);
    const [front, back] = hangWheels({ beams: [beam], bars: [] }, [0.2, undefined], STIFFNESS);
    expect(front!.touching).toBe(true);
    expect(front!.press).toBeGreaterThan(0);
    expect(back!.touching).toBe(false);
    expect(front!.compression - back!.compression).toBeCloseTo(beam.articulationMetres, 12);
  });

  it('swings free, carrying nothing, when the back axle has no ground and the front is pressed too little to reach the limit', () => {
    const beam = beamAbout(0.6, 0.6);
    expect(loadsOn([beam], [0.05, undefined])).toEqual([0, 0]);
  });
});

describe('an anti-roll bar', () => {
  it('takes its stiffness and damping from the part that carries both wheels, the far wheel first', () => {
    const bar = barOf(ANTI_ROLL);
    expect(bar.stiffness).toBe(ANTI_ROLL.stiffnessNewtonsPerMetre);
    expect(bar.damping).toBe(ANTI_ROLL.dampingNewtonSimSecondsPerMetre);
    const { wheels } = beamAxle();
    expect(wheels[bar.ends[0]]!.axle[0]).toBeGreaterThan(wheels[bar.ends[1]]!.axle[0]);
  });

  it('reports a bar on a part carrying one wheel and couples nothing on it', () => {
    const { placed, wheels } = beamAxle(undefined, ANTI_ROLL);
    const stripped = suspensionOf(
      placed.filter(({ id }) => id !== 'wheel_near'),
      wheels.slice(0, 1),
    );
    expect(stripped.bars).toEqual([]);
    expect(stripped.issues).toHaveLength(1);
  });

  it('does nothing on a level bump', () => {
    const level = [0.08, 0.08];
    expect(loadsOn([], level, [barOf(ANTI_ROLL)])).toEqual(loadsOn([], level));
    expect(loadsOn([beamOf(solid(TRACK / 2))], level, [barOf(ANTI_ROLL)])).toEqual(
      loadsOn([beamOf(solid(TRACK / 2))], level),
    );
    expect(dampedOn([0.3, 0.3])).toEqual([0, 0]);
  });

  it('resists roll on springs of their own: the compressed side presses harder, the other lighter, the total kept', () => {
    const rolled = [0.12, 0.08];
    const alone = loadsOn([], rolled);
    const barred = loadsOn([], rolled, [barOf(ANTI_ROLL)]);
    expect(barred[0]).toBeGreaterThan(alone[0]!);
    expect(barred[1]).toBeLessThan(alone[1]!);
    expect(sum(barred)).toBeCloseTo(sum(alone), 9);
  });

  it('stiffens a solid axle’s turn on its springs', () => {
    const { placed, wheels } = beamAxle(solid(TRACK / 2), ANTI_ROLL);
    const { beams, bars } = suspensionOf(placed, wheels);
    const stiffened = loadsOn(beams, [0.12, 0.08], bars);
    const [high, low] = loadsOn(beams, [0.12, 0.08]);
    expect(stiffened[0]).toBeGreaterThan(high!);
    expect(stiffened[1]).toBeLessThan(low!);
  });

  it('lifts a wheel it would have to pull down, which hangs above its ground carrying nothing', () => {
    const bar = barOf({ ...ANTI_ROLL, stiffnessNewtonsPerMetre: 4 * STIFFNESS[0] });
    const [high, low] = hangWheels({ beams: [], bars: [bar] }, [0.12, 0.01], STIFFNESS);
    expect(high!.touching).toBe(true);
    expect(low!.touching).toBe(false);
    expect(low!.press).toBe(0);
    expect(low!.compression).toBeGreaterThan(0.01);
  });

  it('damps the two wheels moving apart, pressing the side compressing faster and easing the other', () => {
    const [faster, slower] = dampedOn([0.4, -0.1]);
    expect(faster).toBeGreaterThan(0);
    expect(faster! + slower!).toBe(0);
    expect(dampedOn([0.4, undefined])).toEqual([0, 0]);
  });

  it('moves no more force than the giving wheel has nor than the taking wheel has room for, so it adds no energy', () => {
    const fast = [0.4, -0.4];
    for (const [forces, peak] of [
      [[PEAK / 2, 1], PEAK],
      [[PEAK - 1, PEAK / 2], PEAK],
    ] as const) {
      const added = dampedOn(fast, forces, peak);
      expect(added[0]! + added[1]!).toBe(0);
      for (const [end, gain] of added.entries()) {
        expect(forces[end]! + gain).toBeGreaterThanOrEqual(0);
        expect(forces[end]! + gain).toBeLessThanOrEqual(peak);
      }
    }
  });
});

describe('the springs under the wheels', () => {
  it('gives each wheel the spring of the nearest part beneath it that states one, and none where no part does', () => {
    const placed = [
      { id: 'body', supportedBy: [], springCyclesPerSimSecond: 3 },
      { id: 'axle', supportedBy: ['body'] },
      { id: 'strut_far', supportedBy: ['axle'], springCyclesPerSimSecond: 1 },
      { id: 'wheel_far', supportedBy: ['strut_far'] },
      { id: 'wheel_near', supportedBy: ['axle'] },
      { id: 'wheel_loose', supportedBy: [] },
    ];
    const wheels = ['wheel_far', 'wheel_near', 'wheel_loose'].map((fittingId) => ({ fittingId }));

    expect(springsOf(placed, wheels)).toStrictEqual([1, 3, undefined]);
  });
});
