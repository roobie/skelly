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
  idleLitresPerSimHour: 1,
  litresPerKilowattHour: 0.3,
  startWattHours: 1,
  chargingWatts: 100,
};
const RATIOS = { ratios: [3.5, 2, 1.3, 0.9], reverseRatio: 3.2 };
const AUTOMATIC: VehicleGearbox = { shift: 'automatic', ...RATIOS, shiftMargin: 0.05 };
const MANUAL: VehicleGearbox = {
  shift: 'manual',
  ...RATIOS,
  shiftSimSeconds: simSeconds(0.2),
  slipSimSeconds: simSeconds(0.5),
};
const TYRE: VehicleTyre = {
  longitudinal: { friction: 1, peakSlip: 0.12, relaxationMetres: 0.3 },
  lateral: { friction: 1, peakSlip: 0.15, relaxationMetres: 0.3 },
};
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

/** How finely a test walks the grades past a start grade for a band the build stalls on, as rise over run. */
const BAND_PROBE_STEP = 0.01;

/** The test's engine with its torque scaled by `factor`. */
const strongerBy = (factor: number): VehicleEngine => ({
  ...ENGINE,
  torqueCurve: ENGINE.torqueCurve.map(([revs, torque]) => [revs, torque * factor] as const),
});

/** A tyre of the test's own on `friction`. */
const onFriction = (friction: number): VehicleTyre => ({ ...TYRE, longitudinal: { ...TYRE.longitudinal, friction } });

const driveLeg = (fittingId: string, share: number, finalDrive = 4) => ({
  fittingId,
  share,
  finalDrive,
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
    finalDrives = [4, 4],
    shares,
    wheelKg = 20,
    frontWheelKg = wheelKg,
    ahead = 0,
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
    wheelKg?: number;
    /** The front wheels' mass, `wheelKg` by default. */
    frontWheelKg?: number;
    /** Metres. */
    ahead?: number;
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
    centreOfMass: [0, 0.6, ahead],
    wheels: [
      wheel(0.75, 1.3, legOf(FRONT), { tyre: tyres[0]!, massKg: frontWheelKg }),
      wheel(-0.75, 1.3, legOf(FRONT), { tyre: tyres[1]!, massKg: frontWheelKg }),
      wheel(0.75, -1.3, legOf(REAR), { tyre: tyres[2]!, massKg: wheelKg }),
      wheel(-0.75, -1.3, legOf(REAR), { tyre: tyres[3]!, massKg: wheelKg }),
    ],
    drive,
  };
};

/**
 * A tracked build of the test's car, its gearbox automatic: on each side three wheels in a row that side's leg drives,
 * the rear one the sprocket, lifted by `sprocketLift`, and the front one on `frontTyre`. They turn as the side's band
 * unless `banded` is false, when each turns alone.
 */
const tracked = ({
  sprocketLift = 0,
  frontTyre = TYRE,
  banded = true,
}: {
  sprocketLift?: number;
  frontTyre?: VehicleTyre;
  banded?: boolean;
} = {}): TractionBuild => ({
  ...car([FRONT, REAR], { gearbox: AUTOMATIC }),
  wheels: [0.75, -0.75].flatMap((x, side) =>
    [1.3, 0, -1.3].map((z, at) => ({
      ...wheel(x, z, side, { lift: at === 2 ? sprocketLift : 0, tyre: at === 0 ? frontTyre : TYRE }),
      ...(banded ? { trackSide: side } : {}),
    })),
  ),
});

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
    expect(third.pullsAwayUp(third.startGrade + BAND_PROBE_STEP), 'stalls just past the start grade').toBe(false);
    const steeper = Array.from(
      { length: Math.floor((third.holdGrade - third.startGrade) / BAND_PROBE_STEP) },
      (_, step) => third.startGrade + (step + 1) * BAND_PROBE_STEP,
    );
    expect(steeper.some(third.pullsAwayUp), 'pulls away again up a steeper grade').toBe(true);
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

  it('predicts a differential the build comes with locked as the coupling it then is', () => {
    const ahead = { tyres: [onFriction(0.1), onFriction(0.1), TYRE, TYRE] };
    const open = car([FRONT, REAR], ahead);
    const { couplings } = car([FRONT, REAR], { coupled: true }).drive;
    const factory = (stage: 'open' | 'centre'): TractionBuild => ({
      ...open,
      drive: {
        ...open.drive,
        locks: { steps: [{ role: 'centre', dividers: [], couplings }], factory: stage, ends: [] },
      },
    });
    expect(first(factory('centre')).launchAcceleration).toBe(
      first(car([FRONT, REAR], { ...ahead, coupled: true })).launchAcceleration,
    );
    // One left open joins nothing.
    expect(first(factory('open')).launchAcceleration).toBe(first(open).launchAcceleration);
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

  it('passes the drive of a track’s wheel that hangs clear to the ground through its band', () => {
    const [standing, hanging] = [first(tracked()), first(tracked({ sprocketLift: 0.2 }))];
    expect(standing.launchLimit).toBe('torque');
    expect(hanging.launchAcceleration).toBeCloseTo(standing.launchAcceleration, 9);
  });

  it('holds a track’s band to the grip of all the wheels it stands on together', () => {
    // On ice, a front wheel alone grips less than its share of the drive; in a band, the others take what it cannot.
    const iced = { frontTyre: onFriction(0.1) };
    expect(first(tracked(iced)).launchAcceleration).toBeGreaterThan(
      first(tracked({ ...iced, banded: false })).launchAcceleration,
    );
  });

  it('gives a driven wheel that hangs clear of the ground no grip', () => {
    const build = car([REAR], { lowRange: 4 });
    const hanging: TractionBuild = { ...build, wheels: [...build.wheels, wheel(0, -2, 0, { lift: 0.5 })] };
    expect(lowOf(hanging).gripNewtons).toBeCloseTo(lowOf(build).gripNewtons, 6);
  });
});
