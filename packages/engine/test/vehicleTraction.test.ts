import { describe, expect, it } from 'vitest';
import type { VehicleEngine, VehicleGearbox, VehicleTyre } from '../src/core/schema.ts';
import { simSeconds } from '../src/core/time.ts';
import type { DrivePlan } from '../src/core/vehicleDriveline.ts';
import { type TractionBuild, type TractionWheel, tractionOf } from '../src/core/vehicleTraction.ts';

const ENGINE: VehicleEngine = {
  idleRevs: 800,
  redlineRevs: 6000,
  torqueCurve: [
    [800, 120],
    [3000, 200],
    [6000, 150],
  ],
  brakingNm: 40,
  startSimSeconds: simSeconds(0.5),
  fuel: 'gasoline',
};
const RATIOS = { ratios: [3.5, 2, 1.3, 0.9], reverseRatio: 3.2 };
const AUTOMATIC: VehicleGearbox = { shift: 'automatic', ...RATIOS, shiftMargin: 0.05 };
const MANUAL: VehicleGearbox = {
  shift: 'manual',
  ...RATIOS,
  shiftSimSeconds: simSeconds(0.2),
  slipSimSeconds: simSeconds(0.5),
};
const TYRE: VehicleTyre = { longitudinal: { friction: 1, peakSlip: 0.12 }, lateral: { friction: 1, peakSlip: 0.15 } };
const WORLD = { gravity: 9.81, rollingResistance: 0.015 };
const [FRONT, REAR] = [0, 1];

const wheel = (
  x: number,
  z: number,
  leg: number | undefined,
  { lift = 0, tyre = TYRE, massKg = 20 }: { lift?: number; tyre?: VehicleTyre; massKg?: number } = {},
): TractionWheel => ({
  axle: [x, 0.3 + lift, z],
  rollingRadiusMetres: 0.3,
  massKg,
  tyre,
  leg,
});

/** A tyre of the test's own on `friction`. */
const onFriction = (friction: number): VehicleTyre => ({ ...TYRE, longitudinal: { ...TYRE.longitudinal, friction } });

const driveLeg = (fittingId: string, share: number, finalDrive = 4) => ({
  fittingId,
  share,
  finalDrive,
  carries: new Set<string>(),
});

/** A car on four wheels, front axle ahead, driven by whichever axles `driven` names, its centre of mass mid-way. */
const car = (
  driven: readonly number[],
  {
    gearbox = MANUAL,
    coupled = false,
    lowRange,
    engine = ENGINE,
    tyres = [TYRE, TYRE, TYRE, TYRE],
    finalDrives = [4, 4],
    shares,
    frontWheelKg = 20,
  }: {
    gearbox?: VehicleGearbox;
    coupled?: boolean;
    lowRange?: number;
    engine?: VehicleEngine;
    /** Front right, front left, rear right, rear left. */
    tyres?: readonly VehicleTyre[];
    /** Front, rear. */
    finalDrives?: readonly [number, number];
    /** Each driven axle's share of the drive, in `driven`'s order; even by default. */
    shares?: readonly number[];
    frontWheelKg?: number;
  } = {},
): TractionBuild => {
  const legs = driven.map((axle) =>
    driveLeg(axle === FRONT ? 'front' : 'rear', shares?.[driven.indexOf(axle)] ?? 1 / driven.length, finalDrives[axle]),
  );
  const legOf = (axle: number) => (driven.includes(axle) ? driven.indexOf(axle) : undefined);
  const drive: DrivePlan = {
    engine,
    gearbox,
    legs,
    couplings: coupled ? [{ outputs: legs.map((_, index) => [index]) }] : [],
    ...(lowRange === undefined ? {} : { lowRange }),
  };
  return {
    massKg: 1200,
    centreOfMass: [0, 0.6, 0],
    wheels: [
      wheel(0.75, 1.3, legOf(FRONT), { tyre: tyres[0]!, massKg: frontWheelKg }),
      wheel(-0.75, 1.3, legOf(FRONT), { tyre: tyres[1]!, massKg: frontWheelKg }),
      wheel(0.75, -1.3, legOf(REAR), { tyre: tyres[2]! }),
      wheel(-0.75, -1.3, legOf(REAR), { tyre: tyres[3]! }),
    ],
    drive,
  };
};

const first = (build: TractionBuild) => tractionOf(build, WORLD)[0]!;
const lowOf = (build: TractionBuild) => tractionOf(build, WORLD).find(({ range }) => range === 'low')!;

describe('tractionOf', () => {
  it('puts the engine on the ground in proportion to the gear and range ratios', () => {
    const gears = tractionOf(car([REAR], { lowRange: 2.5 }), WORLD);
    const high = gears.filter(({ range }) => range === 'high');
    const low = gears.filter(({ range }) => range === 'low');
    expect(low).toHaveLength(high.length);
    high.forEach(({ pullNewtons }, index) => {
      expect(pullNewtons / high[0]!.pullNewtons).toBeCloseTo(RATIOS.ratios[index]! / RATIOS.ratios[0]!, 9);
      expect(low[index]!.pullNewtons / pullNewtons).toBeCloseTo(2.5, 9);
    });
  });

  it('launches a coupled all-wheel drive that spins every tyre at its friction, rolling only slowing the wheels', () => {
    const launch = first(car([FRONT, REAR], { coupled: true, lowRange: 4 }));
    const low = lowOf(car([FRONT, REAR], { coupled: true, lowRange: 4 }));
    expect(launch.launchLimit).toBe('torque');
    expect(low.launchLimit).toBe('grip');
    expect(low.launchAcceleration).toBeCloseTo(WORLD.gravity * TYRE.longitudinal.friction, 6);
  });

  it('grips harder on the driven rear and softer on the driven front as the pull leans the weight back', () => {
    const rear = lowOf(car([REAR], { lowRange: 4 }));
    const front = lowOf(car([FRONT], { lowRange: 4 }));
    expect([rear.launchLimit, front.launchLimit]).toEqual(['grip', 'grip']);
    const halfWeight = (1200 * WORLD.gravity * TYRE.longitudinal.friction) / 2;
    expect(rear.gripNewtons).toBeGreaterThan(halfWeight);
    expect(front.gripNewtons).toBeLessThan(halfWeight);
  });

  it('holds a manual box back on a grade by the speed its clutch must reach before it has slipped too long', () => {
    const manual = tractionOf(car([REAR]), WORLD);
    const automatic = tractionOf(car([REAR], { gearbox: AUTOMATIC }), WORLD);
    const top = RATIOS.ratios.length - 1;
    expect(manual[top]!.gradeLimit).toBe('clutch');
    expect(manual[top]!.startGrade).toBeLessThan(automatic[top]!.startGrade);
  });

  it('pulls a manual box away by wheelspin where the build alone reaches idle speed too late', () => {
    const slippery = car([REAR], { tyres: [TYRE, TYRE, onFriction(0.3), onFriction(0.3)] });
    const top = tractionOf(slippery, WORLD).at(-1)!;
    const idleSpeed = (top.redlineSpeed * ENGINE.idleRevs) / ENGINE.redlineRevs;
    expect(top.launchLimit).toBe('grip');
    expect(top.launchAcceleration * MANUAL.slipSimSeconds).toBeLessThan(idleSpeed);
    expect(top.startGrade).toBeGreaterThan(0);
  });

  it('keeps a manual box climbing on its clutch slipping again, short of peak torque and past its closed torque', () => {
    const grippy = { tyres: [TYRE, TYRE, onFriction(2), onFriction(2)] };
    const manual = first(car([REAR], grippy));
    const peak = first(car([REAR], { ...grippy, gearbox: AUTOMATIC }));
    const [idle, peakTorque] = [ENGINE.torqueCurve[0]![1], ENGINE.torqueCurve[1]![1]];
    const flat = (torque: number): VehicleEngine => ({
      ...ENGINE,
      torqueCurve: [
        [ENGINE.idleRevs, torque],
        [ENGINE.redlineRevs, torque],
      ],
    });
    expect(peakTorque).toBeGreaterThan(idle);
    const closed = first(car([REAR], { ...grippy, gearbox: AUTOMATIC, engine: flat(idle) }));
    expect(peak.launchLimit).toBe('torque');
    expect(manual.holdGrade).toBeLessThan(peak.holdGrade);
    expect(manual.holdGrade).toBeGreaterThan(closed.holdGrade);
  });

  it('moves a coupling’s torque between its shafts, not between the wheels of one shaft', () => {
    const iced = onFriction(0.1);
    const across = { tyres: [TYRE, iced, TYRE, iced] };
    const ahead = { tyres: [iced, iced, TYRE, TYRE] };
    // One wheel of each shaft on ice: each shaft holds only to that wheel, so there is no shaft to move torque to.
    expect(first(car([FRONT, REAR], { ...across, coupled: true })).launchAcceleration).toBeCloseTo(
      first(car([FRONT, REAR], across)).launchAcceleration,
      6,
    );
    // The whole front on ice: the coupling moves its torque to the rear, which grips.
    expect(first(car([FRONT, REAR], { ...ahead, coupled: true })).launchAcceleration).toBeGreaterThan(
      first(car([FRONT, REAR], ahead)).launchAcceleration,
    );
  });

  it('moves a coupling’s drive to a gripping shaft whose own share does not cover its rolling', () => {
    // The rear's 1% of the drive does not cover its rolling; the iced front takes the rest and cannot hold it, so the
    // coupling moves it to the rear, and the split no longer matters.
    const iced = { coupled: true, tyres: [onFriction(0.1), onFriction(0.1), TYRE, TYRE] };
    const top = RATIOS.ratios.length - 1;
    const even = tractionOf(car([FRONT, REAR], iced), WORLD)[top]!;
    const frontHeavy = tractionOf(car([FRONT, REAR], { ...iced, shares: [0.99, 0.01] }), WORLD)[top]!;
    expect(even.launchLimit).toBe('torque');
    expect(frontHeavy.launchAcceleration).toBeCloseTo(even.launchAcceleration, 6);
  });

  it('evens a coupling’s drive out by spin once every shaft has a wheel spinning, whatever its first split', () => {
    // One wheel of each axle on ice and the low range's torque: both shafts spin a wheel, and the coupling turns them
    // at one speed, so the drive settles where they spin up alike, and with it the push and the wheelspin.
    const split = {
      coupled: true,
      lowRange: 4,
      gearbox: { ...MANUAL, ratios: RATIOS.ratios.slice(0, 1) },
      tyres: [onFriction(0.1), TYRE, onFriction(0.1), TYRE],
    };
    const even = lowOf(car([FRONT, REAR], split));
    const frontHeavy = lowOf(car([FRONT, REAR], { ...split, shares: [0.99, 0.01] }));
    expect(even.launchLimit).toBe('grip');
    expect(frontHeavy.launchAcceleration).toBeCloseTo(even.launchAcceleration, 6);
    expect(frontHeavy.startGrade).toBeCloseTo(even.startGrade, 6);
  });

  it('spins a coupled massless wheel that has let go as its shaft’s share of the group’s spin asks', () => {
    // Massless front wheels let go and take no more push; the rear takes the rest and spins, and the coupling turns the
    // front as fast, so the clutch closes on the same wheelspin whatever the split.
    const slippery = onFriction(0.1);
    const second = {
      coupled: true,
      frontWheelKg: 0,
      gearbox: { ...MANUAL, ratios: RATIOS.ratios.slice(1, 2) },
      tyres: [slippery, slippery, slippery, slippery],
    };
    const [even] = tractionOf(car([FRONT, REAR], second), WORLD);
    const [frontHeavy] = tractionOf(car([FRONT, REAR], { ...second, shares: [0.99, 0.01] }), WORLD);
    expect(even!.launchLimit).toBe('grip');
    expect(even!.startGrade).toBeGreaterThan(0);
    expect(frontHeavy!.gradeLimit).toBe(even!.gradeLimit);
    expect(frontHeavy!.startGrade).toBeCloseTo(even!.startGrade, 6);
  });

  it('predicts nothing for a coupling whose outputs are geared unlike, which winds up', () => {
    expect(tractionOf(car([FRONT, REAR], { coupled: true, finalDrives: [2, 8] }), WORLD)).toEqual([]);
    expect(tractionOf(car([FRONT, REAR], { finalDrives: [2, 8] }), WORLD)).not.toEqual([]);
    expect(tractionOf(car([FRONT, REAR], { coupled: true }), WORLD)).not.toEqual([]);
  });

  it('gives a driven wheel that hangs clear of the ground no grip', () => {
    const build = car([REAR], { lowRange: 4 });
    const hanging: TractionBuild = { ...build, wheels: [...build.wheels, wheel(0, -2, 0, { lift: 0.5 })] };
    expect(lowOf(hanging).gripNewtons).toBeCloseTo(lowOf(build).gripNewtons, 6);
  });
});
