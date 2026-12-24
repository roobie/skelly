import { axlesOf, type DriveInput, IDLE_INPUT } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { FORWARD } from '../src/vehicleMotion/frameAxes.ts';
import type { TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { type CarPose, VehicleBench } from './vehicleBench.ts';
import type { DrivableCar } from './vehicleRapierSupport.ts';
import { FLAT, type Ground, HARD, type ParkedCar, parkedCars, sourceOf } from './vehicleTestSupport.ts';

export const LIFT_METRES = 0.2;
export const SETTLE_SECONDS = 2;

interface Trial {
  readonly car: DrivableCar;
  readonly contact: ContactModelName;
  readonly ground?: Ground;
  /** The block `ground` is made of; hard by default, so a one-block rise stays a square step. */
  readonly block?: number;
  readonly input?: Partial<DriveInput>;
  readonly seconds: number;
}

/** What a car did over a trial, measured against the nose it had when the input began. */
interface Outcome {
  /** Metres moved along the starting nose. */
  readonly along: number;
  /** Radians the nose turned about up since the input began: positive is left, negative is right. */
  readonly turn: number;
  /** Metres moved over the ground plane. */
  readonly drift: number;
  /** The lowest height the car reached from the input's start, relative to where it began. */
  readonly lowest: number;
  /** Metres the car stood higher at the end than where it began. */
  readonly climbed: number;
  /** Radians the first wheel turned about its axle, as the drawing turns it: positive rolls the car forwards. */
  readonly spin: number;
  /** The highest speed the car reached during the input. */
  readonly fastest: number;
}

export const quaternionOf = ({ rotation: q }: CarPose) => new Quaternion(q.x, q.y, q.z, q.w);
export const positionOf = ({ position: p }: CarPose) => new Vector3(p.x, p.y, p.z);
export const noseOf = (pose: CarPose) => new Vector3(...FORWARD).applyQuaternion(quaternionOf(pose));

/** Parks the car on `ground`, level with its start and settled, on the bench. */
export const park = ({
  car,
  contact,
  ground = FLAT,
  block = HARD,
  source = sourceOf(ground, block),
}: Omit<Trial, 'input' | 'seconds'> & { readonly source?: TerrainSource }): VehicleBench => {
  const bench = new VehicleBench({ source });
  bench.addCar(car, { placement: { ...car.placement, yaw: 0 }, lift: LIFT_METRES, contactModel: contact });
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    bench.step();
  }
  return bench;
};

/** Parks the car, lets it settle, then applies `input` for `seconds`. */
export const run = ({ input = {}, seconds, ...parking }: Trial): Outcome => {
  const bench = park(parking);
  const start = bench.carPose();
  bench.driveInput = { ...IDLE_INPUT, ...input };
  let lowest = 0;
  let fastest = 0;
  const spun = bench.wheelPoses()[0]?.spinRadians ?? 0;
  for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
    bench.step();
    lowest = Math.min(lowest, bench.carPose().position.y - start.position.y);
    fastest = Math.max(fastest, bench.carPose().speed);
  }
  const end = bench.carPose();
  const spin = (bench.wheelPoses()[0]?.spinRadians ?? 0) - spun;
  bench.dispose();
  const [startNose, endNose] = [noseOf(start), noseOf(end)];
  const moved = positionOf(end).sub(positionOf(start));
  return {
    along: moved.dot(startNose),
    turn: Math.atan2(startNose.clone().cross(endNose).y, startNose.dot(endNose)),
    drift: Math.hypot(moved.x, moved.z),
    lowest,
    climbed: moved.y,
    spin,
    fastest,
  };
};

export const steerable = ({ model }: ParkedCar) =>
  model.wheels.length >= 4 &&
  model.wheels.some(({ leg }) => leg !== undefined) &&
  model.wheels.some(({ steered }) => steered);

/** The lightest and the heaviest car that has a driven and a steered wheel, so one model is tried at both extremes. */
export const extremes = (): ParkedCar[] => {
  const byMass = parkedCars()
    .filter(steerable)
    .sort((a, b) => a.model.massKg - b.model.massKg);
  return [byMass[0]!, byMass.at(-1)!];
};

/** Steerable builds on more than two axles, where a model that assumes a front and a rear pair goes wrong. */
export const multiAxle = (): ParkedCar[] =>
  parkedCars().filter((car) => steerable(car) && axlesOf(car.model).length > 2);
