import { simSeconds } from '@skelly/engine/sim';
import type { DrivePlan, WheelBrake } from '@skelly/engine/vehicles';
import type { CarModel, WheelFitting } from '../src/debug/driveSpike/carModel.ts';
import type { ParkedCar } from './driveSpikeSupport.ts';
import { GROUND_BLOCK } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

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
const POWERTRAIN: Pick<DrivePlan, 'engine' | 'gearbox'> = {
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
  },
  gearbox: { shift: 'automatic', ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 4.8, shiftMargin: 0.05 },
};
const FINAL_DRIVE = 9;

/**
 * A car of one hull box and a wheel at each end of each axle, its mass and inertia spread over the hull, parked on the
 * flat ground of `GROUND_BLOCK`. Every driven axle takes an equal share of the drive through its own differential.
 */
export const fixtureCar = ({
  name,
  massKg,
  axles,
}: FixtureCar): Pick<ParkedCar, 'blueprint' | 'model' | 'placement'> => {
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
        leg: undefined,
        sprung: true,
      }),
    ),
  );
  const driven = axles.flatMap(({ driven: isDriven }, index) => (isDriven ? [index] : []));
  const legOf = new Map(driven.map((axle, leg) => [axle, leg]));
  const zs = axles.map(({ z }) => z);
  const halfLength = (Math.max(...zs) - Math.min(...zs)) / 2 + RADIUS_METRES;
  const middle = (Math.max(...zs) + Math.min(...zs)) / 2;
  const hull = [{ min: [-0.85, 0.35, middle - halfLength], max: [0.85, 1.4, middle + halfLength] }] as const;
  const [width, height, length] = [1.7, 1.05, 2 * halfLength];
  const model: CarModel = {
    massKg,
    centreOfMass: [0, 0.6, middle],
    inertiaDiagonal: [
      (massKg / 12) * (height * height + length * length),
      (massKg / 12) * (width * width + length * length),
      (massKg / 12) * (width * width + height * height),
    ],
    hullBoxes: hull,
    boxes: hull,
    wheels: wheels.map((wheel, index) => ({ ...wheel, leg: legOf.get(Math.floor(index / 2)) })),
    drive:
      driven.length === 0
        ? undefined
        : {
            ...POWERTRAIN,
            legs: driven.map((axle) => ({
              fittingId: `axle-${axle}`,
              share: 1 / driven.length,
              finalDrive: FINAL_DRIVE,
              carries: new Set<string>(),
            })),
            couplings: [],
          },
    beams: [],
    bars: [],
    brakes: wheels.map((_, index) => axles[Math.floor(index / 2)]!.brake),
  };
  return {
    blueprint: name,
    model,
    placement: { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 },
  };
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

/** The deceleration the car's pedal brakes give it on their own, in metres a second squared. */
export const pedalDecel = ({ model }: Pick<ParkedCar, 'model'>): number =>
  model.brakes.reduce((sum, { pedal }) => sum + pedal, 0) / RADIUS_METRES / model.massKg;
