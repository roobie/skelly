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

const wheel = (x: number, z: number, leg: number | undefined, lift = 0): TractionWheel => ({
  axle: [x, 0.3 + lift, z],
  rollingRadiusMetres: 0.3,
  massKg: 20,
  tyre: TYRE,
  leg,
});

const driveLeg = (fittingId: string, share: number) => ({
  fittingId,
  share,
  finalDrive: 4,
  carries: new Set<string>(),
});

/** A car on four wheels, front axle ahead, driven by whichever axles `driven` names, its centre of mass mid-way. */
const car = (
  driven: readonly number[],
  {
    gearbox = MANUAL,
    coupled = false,
    lowRange,
  }: { gearbox?: VehicleGearbox; coupled?: boolean; lowRange?: number } = {},
): TractionBuild => {
  const legs = driven.map((axle) => driveLeg(axle === FRONT ? 'front' : 'rear', 1 / driven.length));
  const legOf = (axle: number) => (driven.includes(axle) ? driven.indexOf(axle) : undefined);
  const drive: DrivePlan = {
    engine: ENGINE,
    gearbox,
    legs,
    couplings: coupled ? [{ outputs: legs.map((_, index) => [index]) }] : [],
    ...(lowRange === undefined ? {} : { lowRange }),
  };
  return {
    massKg: 1200,
    centreOfMass: [0, 0.6, 0],
    wheels: [
      wheel(0.75, 1.3, legOf(FRONT)),
      wheel(-0.75, 1.3, legOf(FRONT)),
      wheel(0.75, -1.3, legOf(REAR)),
      wheel(-0.75, -1.3, legOf(REAR)),
    ],
    drive,
  };
};

const first = (build: TractionBuild) => tractionOf(build, WORLD)[0]!;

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

  it('launches a coupled all-wheel drive that spins every tyre at its friction less rolling', () => {
    const launch = first(car([FRONT, REAR], { coupled: true, lowRange: 4 }));
    const low = tractionOf(car([FRONT, REAR], { coupled: true, lowRange: 4 }), WORLD).find(
      ({ range }) => range === 'low',
    )!;
    expect(launch.launchLimit).toBe('torque');
    expect(low.launchLimit).toBe('grip');
    expect(low.launchAcceleration).toBeCloseTo(
      WORLD.gravity * (TYRE.longitudinal.friction - WORLD.rollingResistance),
      6,
    );
  });

  it('grips harder on the driven rear and softer on the driven front as the pull leans the weight back', () => {
    const rear = tractionOf(car([REAR], { lowRange: 4 }), WORLD).find(({ range }) => range === 'low')!;
    const front = tractionOf(car([FRONT], { lowRange: 4 }), WORLD).find(({ range }) => range === 'low')!;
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
    for (const { startGrade, holdGrade, gradeability } of [...manual, ...automatic]) {
      expect(gradeability).toBe(Math.min(startGrade, holdGrade));
    }
  });

  it('gives a driven wheel that hangs clear of the ground no grip', () => {
    const build = car([REAR], { lowRange: 4 });
    const hanging: TractionBuild = { ...build, wheels: [...build.wheels, wheel(0, -2, 0, 0.5)] };
    const low = (of: TractionBuild) => tractionOf(of, WORLD).find(({ range }) => range === 'low')!;
    expect(low(hanging).gripNewtons).toBeCloseTo(low(build).gripNewtons, 6);
  });
});
