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

/** The test's engine with its torque scaled by `factor`. */
const strongerBy = (factor: number): VehicleEngine => ({
  ...ENGINE,
  torqueCurve: ENGINE.torqueCurve.map(([revs, torque]) => [revs, torque * factor] as const),
});

/** A tyre of the test's own on `friction`. */
const onFriction = (friction: number): VehicleTyre => ({ ...TYRE, longitudinal: { ...TYRE.longitudinal, friction } });

const driveLeg = (fittingId: string, share: number) => ({
  fittingId,
  share,
  finalDrive: 4,
  carries: new Set<string>(),
});

/**
 * A car on four wheels, front axle ahead, driven by whichever axles `driven` names, its centre of mass mid-way unless
 * `ahead` moves it towards the front axle.
 */
const car = (
  driven: readonly number[],
  {
    gearbox = MANUAL,
    coupled = false,
    lowRange,
    engine = ENGINE,
    tyres = [TYRE, TYRE, TYRE, TYRE],
    wheelKg = 20,
    ahead = 0,
  }: {
    gearbox?: VehicleGearbox;
    coupled?: boolean;
    lowRange?: number;
    engine?: VehicleEngine;
    /** Front right, front left, rear right, rear left. */
    tyres?: readonly VehicleTyre[];
    wheelKg?: number;
    /** Metres. */
    ahead?: number;
  } = {},
): TractionBuild => {
  const legs = driven.map((axle) => driveLeg(axle === FRONT ? 'front' : 'rear', 1 / driven.length));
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
    centreOfMass: [0, 0.6, ahead],
    wheels: [
      wheel(0.75, 1.3, legOf(FRONT), { tyre: tyres[0]!, massKg: wheelKg }),
      wheel(-0.75, 1.3, legOf(FRONT), { tyre: tyres[1]!, massKg: wheelKg }),
      wheel(0.75, -1.3, legOf(REAR), { tyre: tyres[2]!, massKg: wheelKg }),
      wheel(-0.75, -1.3, legOf(REAR), { tyre: tyres[3]!, massKg: wheelKg }),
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

  it('pulls a manual box away up no grade past gentler ones where its clutch slips too long', () => {
    const slow: VehicleGearbox = { ...MANUAL, slipSimSeconds: simSeconds(1.2) };
    const spinning = tractionOf(
      car([FRONT, REAR], { gearbox: slow, tyres: new Array(4).fill(onFriction(0.5)) }),
      WORLD,
    )[1]!;
    // Tyres this slippery spin from the steepest grade the build's speed alone reaches idle speed in time, and pull it
    // away up every grade it climbs.
    expect(spinning.startGrade).toBe(spinning.holdGrade);
    // A coupled drive whose tyres spin only once the weight leans far enough back: up the grades between, the clutch
    // slips too long, as it does under tyres that never spin. Its coupling's push on the grades it grips leaves no
    // spare torque to count as wheelspin.
    const leaning = (friction: number) =>
      tractionOf(
        car([FRONT, REAR], {
          coupled: true,
          ahead: 0.5,
          engine: strongerBy(2.5),
          gearbox: { ...MANUAL, slipSimSeconds: simSeconds(3) },
          tyres: new Array(4).fill(onFriction(friction)),
        }),
        WORLD,
      ).at(-1)!;
    const [slips, grips] = [leaning(0.55), leaning(2)];
    expect(slips.startGrade).toBeLessThan(slips.holdGrade);
    expect(slips.startGrade).toBeCloseTo(grips.startGrade, 9);
  });

  it('pulls a manual box away up no grade past a band its tyres spin up on too slowly', () => {
    // The front tyres spin as the build's speed falls short, but less than its speed falls up steeper grades, until the
    // weight leans back far enough to spin the rear ones too.
    const third = tractionOf(
      car([FRONT, REAR], {
        ahead: 0.5,
        wheelKg: 150,
        engine: strongerBy(2.5),
        gearbox: { ...MANUAL, slipSimSeconds: simSeconds(1.2) },
        tyres: new Array(4).fill(onFriction(0.7)),
      }),
      WORLD,
    )[2]!;
    expect(third.gradeLimit).toBe('clutch');
    expect(third.startGrade).toBeLessThan(third.holdGrade);
  });

  it('keeps a manual box climbing any grade its peak torque holds, its clutch slipping again when the engine lugs', () => {
    const grippy = { tyres: [TYRE, TYRE, onFriction(2), onFriction(2)] };
    const manual = first(car([REAR], grippy));
    const automatic = first(car([REAR], { ...grippy, gearbox: AUTOMATIC }));
    const flatAtIdle: VehicleEngine = {
      ...ENGINE,
      torqueCurve: [
        [ENGINE.idleRevs, ENGINE.torqueCurve[0]![1]],
        [ENGINE.redlineRevs, ENGINE.torqueCurve[0]![1]],
      ],
    };
    const closed = first(car([REAR], { ...grippy, gearbox: AUTOMATIC, engine: flatAtIdle }));
    expect(automatic.launchLimit).toBe('torque');
    expect(closed.holdGrade, 'the engine pulls harder at its peak than at idle').toBeLessThan(automatic.holdGrade);
    expect(manual.holdGrade).toBe(automatic.holdGrade);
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

  it('gives a driven wheel that hangs clear of the ground no grip', () => {
    const build = car([REAR], { lowRange: 4 });
    const hanging: TractionBuild = { ...build, wheels: [...build.wheels, wheel(0, -2, 0, { lift: 0.5 })] };
    expect(lowOf(hanging).gripNewtons).toBeCloseTo(lowOf(build).gripNewtons, 6);
  });
});
