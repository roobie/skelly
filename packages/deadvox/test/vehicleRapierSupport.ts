import { readFileSync } from 'node:fs';
import type { Registry } from '@skelly/engine/content';
import {
  type BodyPose,
  carModelOf,
  type DriveInput,
  IDLE_INPUT,
  type MotionStep,
  NO_OBSTACLES,
  type ObstacleSource,
  Powertrain,
  type PowertrainState,
  parkedPlacementOf,
  type Velocity,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { createRapierPort, type RapierPort } from '../src/vehicleMotion/rapierPort.ts';
import type { PatchReach, TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { api, driveSpikeRegistry, GRAVITY, GROUND_BLOCK, HARD, type ParkedCar, sourceOf } from './driveSpikeSupport.ts';
import { createRuntime, scale } from './snapshotTestSupport.ts';

export const loadSolver = () => awaitRapier(readFileSync(rapierWasmUrl()));

export const poseOfPlacement = ({ position: [x, y, z], yaw }: ParkedCar['placement'], lift = 0): BodyPose => ({
  position: { x, y: y + lift, z },
  rotation: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
});

/** A car on the port with its powertrain, stepped as the motion owner steps it. */
export interface Driven {
  readonly port: RapierPort;
  readonly car: ParkedCar;
  readonly powertrain: Powertrain | undefined;
  step: (input?: Partial<DriveInput>) => MotionStep;
  run: (steps: number, input?: Partial<DriveInput>) => MotionStep;
}

/** A parked build with the fittings in `absent` gone and those in `open` opened, as the game builds one. */
export const buildCar = (
  registry: Registry,
  blueprint: string,
  { absent = [], open = [] }: { absent?: readonly string[]; open?: readonly string[] } = {},
): ParkedCar => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry });
  const id = inventory.registerVehicle(
    { placementKey: `port.${blueprint}`, blueprint, origin: [0, GROUND_BLOCK + 1, 0], facing: 'n' },
    absent,
  );
  for (const fitting of open) {
    inventory.vehicles.setOpen(registry, id, fitting, true);
  }
  const vehicle = inventory.vehicles.get(id)!;
  return {
    blueprint,
    vehicle,
    model: carModelOf(registry, vehicle),
    placement: parkedPlacementOf(vehicle, scale.blockSize),
  };
};

export const driveCar = (
  car: ParkedCar,
  source: TerrainSource,
  {
    pose = poseOfPlacement(car.placement),
    registry = driveSpikeRegistry(),
    reach,
    from = { running: true },
    obstacles = NO_OBSTACLES,
    port = createRapierPort({ api, registry, source, gravity: GRAVITY, ...(reach && { reach }) }),
  }: {
    pose?: BodyPose;
    registry?: Registry;
    reach?: PatchReach;
    from?: PowertrainState | { running: boolean };
    port?: RapierPort;
    obstacles?: ObstacleSource;
  } = {},
): Driven => {
  const { vehicle, model } = car;
  port.activate(
    { vehicleId: 1, vehicle, car: model, parked: parkedPlacementOf(vehicle, source.blockSize) },
    pose,
    obstacles,
  );
  const powertrain =
    model.drive &&
    new Powertrain(
      model.drive,
      model.wheels.map(({ leg }) => leg),
      STEP_SECONDS,
      from,
    );
  const step = (input: Partial<DriveInput> = {}) =>
    port.step({ input: { ...IDLE_INPUT, ...input }, powertrain, stepSimSeconds: STEP_SECONDS });
  return {
    port,
    car,
    powertrain,
    step,
    run: (steps, input) => {
      let last = step(input);
      for (let done = 1; done < steps; done++) {
        last = step(input);
      }
      return last;
    },
  };
};

/** The moving car's body, for a test that puts it somewhere or sends it somewhere. */
export const bodyOf = (driven: Driven) => {
  const { body } = driven.port.snapshot() as { body: number };
  return driven.port.world()!.getRigidBody(body);
};

/** Puts the body of `driven` moving at `velocity`, as a crash begins. */
export const throwAt = (driven: Driven, velocity: { x: number; y: number; z: number }): void => {
  bodyOf(driven).setLinvel(velocity, true);
};

/** The solver's distance unit on the last step. */
export const unitOf = (driven: Driven): number => driven.port.world()!.integrationParameters.lengthUnit;

/** The corners of every envelope of the car at `pose`, in world metres. */
export const worldPoints = (driven: Driven, pose: BodyPose): Vector3[] => {
  const { x, y, z, w } = pose.rotation;
  const turn = new Quaternion(x, y, z, w);
  const at = new Vector3(pose.position.x, pose.position.y, pose.position.z);
  return driven.port
    .envelopes()
    .flatMap(({ points }) => points.map(([px, py, pz]) => new Vector3(px, py, pz).applyQuaternion(turn).add(at)));
};

/** Block column the wall stands from. */
export const WALL = 40;
export const WALL_FACE = WALL * scale.blockSize;
export const GROUND_TOP = (GROUND_BLOCK + 1) * scale.blockSize;
/** Square-edged ground with a wall too tall to climb along x, or along z. */
export const walled = (axis: 'x' | 'z') =>
  sourceOf((x, z) => ((axis === 'x' ? x : z) >= WALL ? GROUND_BLOCK + 12 : GROUND_BLOCK), HARD);
export const flat = () => sourceOf(() => GROUND_BLOCK, HARD);

export const speedOf = ({ x, y, z }: Velocity): number => Math.sqrt(x * x + y * y + z * z);

export const furthest = (driven: Driven, pose: BodyPose, axis: 'x' | 'y' | 'z'): number =>
  Math.max(...worldPoints(driven, pose).map((point) => point[axis]));

export const lowest = (driven: Driven, pose: BodyPose): number =>
  Math.min(...worldPoints(driven, pose).map((point) => point.y));

/** A turn about the world's up axis by `yaw`. */
export const yawed = (yaw: number) => new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw);

/** `car` at its parked place, standing as `rotation`, moved along `axis` to reach `overlap` metres past the wall. */
export const againstWall = (
  registry: Registry,
  car: ParkedCar,
  { axis, overlap, rotation }: { axis: 'x' | 'z'; overlap: number; rotation?: Quaternion },
): BodyPose => {
  const probe = driveCar(car, walled(axis), { registry });
  const pose = poseOfPlacement(car.placement);
  const { x, y, z, w } = rotation ?? pose.rotation;
  const turned = { ...pose, rotation: { x, y, z, w } };
  const reach = furthest(probe, turned, axis) - turned.position[axis];
  probe.port.release();
  return { ...turned, position: { ...turned.position, [axis]: WALL_FACE + overlap - reach } };
};

/**
 * How fast the car is moved across the ground from `from` to `to`, one step apart: a solver that pushes a shape out of
 * what it overlaps may move it without giving it that speed.
 */
export const movedSpeed = (from: BodyPose, to: BodyPose): number => {
  const x = to.position.x - from.position.x;
  const z = to.position.z - from.position.z;
  return Math.sqrt(x * x + z * z) / STEP_SECONDS;
};
