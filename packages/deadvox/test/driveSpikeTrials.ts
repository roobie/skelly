import { axlesOf, type DriveInput, IDLE_INPUT } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { type CarPose, SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { FORWARD } from '../src/vehicleMotion/frameAxes.ts';
import type { TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { api, FLAT, GRAVITY, type Ground, HARD, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';

export const LIFT_METRES = 0.2;
export const SETTLE_SECONDS = 2;

/** A car to put down in the spike: a shipped build parked, or a test's own. */
export type SpikeCar = Pick<ParkedCar, 'blueprint' | 'model' | 'placement'>;

interface Trial {
  readonly car: SpikeCar;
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

/** Parks the car on `ground`, level with its start and settled, in the spike world. */
export const park = ({
  car,
  contact,
  ground = FLAT,
  block = HARD,
  source = sourceOf(ground, block),
}: Omit<Trial, 'input' | 'seconds'> & { readonly source?: TerrainSource }): SpikeWorld => {
  const spike = new SpikeWorld({ api, source, gravity: GRAVITY });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, CONTACT_MODELS[contact]);
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
  }
  return spike;
};

/** Parks the car, lets it settle, then applies `input` for `seconds`. */
export const run = ({ input = {}, seconds, ...parking }: Trial): Outcome => {
  const spike = park(parking);
  const start = spike.carPose()!;
  spike.driveInput = { ...IDLE_INPUT, ...input };
  let lowest = 0;
  let fastest = 0;
  const spun = spike.wheelPoses()[0]?.spinRadians ?? 0;
  for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
    spike.step();
    lowest = Math.min(lowest, spike.carPose()!.position.y - start.position.y);
    fastest = Math.max(fastest, spike.carPose()!.speed);
  }
  const end = spike.carPose()!;
  const spin = (spike.wheelPoses()[0]?.spinRadians ?? 0) - spun;
  spike.dispose();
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
