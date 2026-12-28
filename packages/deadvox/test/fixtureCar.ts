import { laidTrack } from '@skelly/engine/internal/core/vehicleCarModel.ts';
import { simSeconds } from '@skelly/engine/sim';
import { brakesOf, type CarModel, type DrivePlan, type WheelBrake, type WheelFitting } from '@skelly/engine/vehicles';
import { scale } from './snapshotTestSupport.ts';
import type { ParkedCar } from './vehicleTestSupport.ts';
import { GROUND_BLOCK } from './vehicleTestSupport.ts';

/** One axle of a fixture car: where it stands along the car, and whether it steers, is driven and is braked. */
export interface FixtureAxle {
  readonly z: number;
  readonly steered?: boolean;
  readonly driven?: boolean;
  readonly brake: WheelBrake;
}

export interface FixtureCar {
  readonly name: string;
  readonly massKg: number;
  readonly axles: readonly FixtureAxle[];
}

export const RADIUS_METRES = 0.32;
const HALF_TRACK_METRES = 0.75;

/** A tyre of the fixture's own, gripping like a road tyre. */
const TYRE: WheelFitting['tyre'] = {
  longitudinal: { friction: 1, peakSlip: 0.12, relaxationMetres: 0.3 },
  lateral: { friction: 0.9, peakSlip: 0.14, relaxationMetres: 0.3 },
};

/** An engine that pulls the fixture past motorway speed within seconds, through an automatic box. */
const POWERTRAIN: Required<Pick<DrivePlan, 'engine' | 'gearbox'>> = {
  engine: {
    idleRevs: 800,
    redlineRevs: 6500,
    torqueCurve: [
      [800, 150],
      [4000, 250],
      [6500, 200],
    ],
    brakingNm: 40,
    startSimSeconds: simSeconds(0.5),
    fuel: 'gasoline',
    idleLitresPerSimHour: 1,
    litresPerKilowattHour: 0.3,
    startWattHours: 1,
    chargingWatts: 100,
  },
  gearbox: { shift: 'automatic', ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 4.8, shiftMargin: 0.05 },
};
const FINAL_DRIVE = 9;

/**
 * What a fixture's hull gives its model: one box over its running gear, its mass and inertia spread over it, and its
 * centre of mass `centreHeightMetres` up.
 */
const hullOf = (massKg: number, zs: readonly number[], reachMetres: number, centreHeightMetres: number) => {
  const halfLength = (Math.max(...zs) - Math.min(...zs)) / 2 + reachMetres;
  const middle = (Math.max(...zs) + Math.min(...zs)) / 2;
  const hull = [{ min: [-0.85, 0.35, middle - halfLength], max: [0.85, 1.4, middle + halfLength] }] as const;
  const [width, height, length] = [1.7, 1.05, 2 * halfLength];
  return {
    massKg,
    centreOfMass: [0, centreHeightMetres, middle],
    inertiaDiagonal: [
      (massKg / 12) * (height * height + length * length),
      (massKg / 12) * (width * width + length * length),
      (massKg / 12) * (width * width + height * height),
    ],
    hullBoxes: hull,
    boxes: hull,
    beams: [],
    bars: [],
  } satisfies Partial<CarModel>;
};

/**
 * The fixture's powertrain driving `legs` legs through `finalDrive`, each with an equal share of the drive through its
 * own differential.
 */
const driveOf = (legs: number, finalDrive: number): DrivePlan | undefined =>
  legs === 0
    ? undefined
    : {
        ...POWERTRAIN,
        legs: Array.from({ length: legs }, (_, leg) => ({
          fittingId: `leg-${leg}`,
          share: 1 / legs,
          finalDrive,
          carries: new Set<string>(),
        })),
        couplings: [],
      };

/** Where a fixture is parked: on the flat ground of `GROUND_BLOCK`. */
const PLACEMENT: ParkedCar['placement'] = { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 };

/**
 * A car of one hull box and a wheel at each end of each axle, its mass and inertia spread over the hull, parked on the
 * flat ground of `GROUND_BLOCK`. Every driven axle takes an equal share of the drive through its own differential.
 */
export const fixtureCar = ({
  name,
  massKg,
  axles,
}: FixtureCar): Pick<ParkedCar, 'blueprint' | 'model' | 'placement'> => {
  const driven = axles.flatMap(({ driven: isDriven }, index) => (isDriven ? [index] : []));
  const legOf = new Map(driven.map((axle, leg) => [axle, leg]));
  const wheels = axles.flatMap(({ z, steered = false }, index) =>
    [HALF_TRACK_METRES, -HALF_TRACK_METRES].map(
      (x, side): WheelFitting => ({
        fittingId: `axle-${index}-${side}`,
        axle: [x, RADIUS_METRES, z],
        rollingRadiusMetres: RADIUS_METRES,
        widthMetres: 0.2,
        massKg: 20,
        tyre: TYRE,
        spins: true,
        steered,
        leg: legOf.get(index),
        sprung: true,
      }),
    ),
  );
  const model: CarModel = {
    ...hullOf(
      massKg,
      axles.map(({ z }) => z),
      RADIUS_METRES,
      0.6,
    ),
    wheels,
    drive: driveOf(driven.length, FINAL_DRIVE),
    brakes: wheels.map((_, index) => axles[Math.floor(index / 2)]!.brake),
  };
  return { blueprint: name, model, placement: PLACEMENT };
};

/** How a fixture's tracks are braked: the torque each sprocket's brakes hold its band with, as a part states it. */
export interface FixtureSprocket {
  readonly torqueNewtonMetres: number;
  readonly handbrakeNewtonMetres: number;
}

/** A track's road wheels along the car, which stand on the ground, and its sprocket and idler, raised clear of it. */
const ROAD_WHEEL_ZS = [-1.6, -0.8, 0, 0.8, 1.6] as const;
const SPROCKET_Z = 2.3;
const RAISED_METRES = 0.3;
const SPROCKET_RADIUS_METRES = 0.25;
/** A high hull and a short final drive, so the brakes and the drive in low gears move much of the weight along it. */
const TRACKED_CENTRE_HEIGHT_METRES = 1.2;
const TRACKED_FINAL_DRIVE = 15;

/**
 * A build on two tracks, one each side, each driven by its own sprocket, its mass and inertia spread over a high hull,
 * parked on the flat ground of `GROUND_BLOCK`. Each band runs under five road wheels on the ground and rises to a
 * sprocket ahead and an idler behind, smaller and raised clear of it, so the band rests on only some of the wheels it
 * runs under (`packages/engine/src/core/vehicleCarModel.ts`, `laidTrack`). The sprocket's brakes hold the band as
 * one, shared among its wheels as a build's are (`packages/engine/src/core/vehicleBrakes.ts`, `brakesOf`).
 */
export const fixtureTracked = (
  massKg: number,
  sprocket: FixtureSprocket,
): Pick<ParkedCar, 'blueprint' | 'model' | 'placement'> => {
  const sides = [
    { x: HALF_TRACK_METRES, trackSide: 1 },
    { x: -HALF_TRACK_METRES, trackSide: -1 },
  ] as const;
  /** A wheel the band runs under: a road wheel on the ground, or a sprocket or an idler raised clear of it. */
  const rim = (axle: WheelFitting['axle'], radius: number, sprung: boolean) => ({
    axle,
    rollingRadiusMetres: radius,
    widthMetres: 0.4,
    massKg: 20,
    tyre: TYRE,
    spins: true,
    steered: false,
    sprung,
  });
  const bands = sides.map(({ x, trackSide }, leg) =>
    laidTrack(
      [
        rim([x, RADIUS_METRES + RAISED_METRES, SPROCKET_Z], SPROCKET_RADIUS_METRES, false),
        ...ROAD_WHEEL_ZS.map((z) => rim([x, RADIUS_METRES, z], RADIUS_METRES, true)),
        rim([x, RADIUS_METRES + RAISED_METRES, -SPROCKET_Z], SPROCKET_RADIUS_METRES, false),
      ].map((wheel, at): WheelFitting => ({ ...wheel, fittingId: `track-${leg}-${at}`, leg, trackSide })),
      60,
    ),
  );
  const wheels = bands.flat();
  const placed = sides.flatMap((_, leg) => [
    { id: `sprocket-${leg}`, supportedBy: [], brake: sprocket },
    { id: `track-${leg}`, supportedBy: [`sprocket-${leg}`] },
  ]);
  const model: CarModel = {
    ...hullOf(massKg, [SPROCKET_Z, -SPROCKET_Z], SPROCKET_RADIUS_METRES, TRACKED_CENTRE_HEIGHT_METRES),
    wheels,
    drive: driveOf(sides.length, TRACKED_FINAL_DRIVE),
    brakes: brakesOf(
      placed,
      bands.flatMap((stations, leg) => stations.map(() => `track-${leg}`)),
    ),
  };
  return { blueprint: `fixture tracked build of ${massKg} kg`, model, placement: PLACEMENT };
};

/**
 * A front-driven car of `massKg` whose pedal brakes stop it well inside its tyres' grip, harder at the front, and whose
 * handbrake holds only its rear axle, which the engine does not reach, with more than a rear tyre can turn its wheel
 * with, so it locks that axle.
 */
export const fixtureHatch = (massKg: number): Pick<ParkedCar, 'blueprint' | 'model' | 'placement'> =>
  fixtureCar({
    name: `fixture hatch of ${massKg} kg`,
    massKg,
    axles: [
      { z: 1.3, steered: true, driven: true, brake: { pedal: 500, handbrake: 0 } },
      { z: -1.3, brake: { pedal: 300, handbrake: 2000 } },
    ],
  });

/**
 * The deceleration the car's brakes give it on their own, the pedal fully down or the handbrake on, in metres a second
 * squared: the force they hold its wheels with at their rims over its mass.
 */
export const brakeDecel = ({ model }: Pick<ParkedCar, 'model'>, applied: keyof WheelBrake): number =>
  model.brakes.reduce((sum, brake, index) => sum + brake[applied] / model.wheels[index]!.rollingRadiusMetres, 0) /
  model.massKg;
