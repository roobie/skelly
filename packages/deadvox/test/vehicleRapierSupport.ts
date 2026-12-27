import { readFileSync } from 'node:fs';
import type { Registry } from '@skelly/engine/content';
import {
  type BodyPose,
  carModelOf,
  type DriveInput,
  envelopesOf,
  IDLE_INPUT,
  type MotionStep,
  NO_OBSTACLES,
  type ObstacleSource,
  type Powertrain,
  type PowertrainState,
  parkedPlacementOf,
  type Velocity,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { carHull } from '../src/vehicleMotion/carHulls.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { createRapierPort, type RapierPort } from '../src/vehicleMotion/rapierPort.ts';
import type { PatchReach, TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { contactModelNamed, hullEnvelopes, madeUpBuild, powertrainFor, stepAsOwner } from './fixtures/vehicleOnPort.ts';
import { createRuntime, scale } from './snapshotTestSupport.ts';
import { api, GRAVITY, GROUND_BLOCK, HARD, type ParkedCar, sharedRegistry, sourceOf } from './vehicleTestSupport.ts';

export const loadSolver = () => awaitRapier(readFileSync(rapierWasmUrl()));

export const poseOfPlacement = ({ position: [x, y, z], yaw }: ParkedCar['placement'], lift = 0): BodyPose => ({
  position: { x, y: y + lift, z },
  rotation: { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) },
});

/**
 * A car to put on the port: a parked build of content, whose shape the port reads off the build, or a test's made-up one
 * with no instance, whose shape is its model's hull boxes.
 */
export type DrivableCar = Pick<ParkedCar, 'blueprint' | 'model' | 'placement'> & Partial<Pick<ParkedCar, 'vehicle'>>;

/** A car on the port with its powertrain, stepped as the motion owner steps it. */
export interface Driven {
  readonly port: RapierPort;
  readonly car: DrivableCar;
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
  car: DrivableCar,
  source: TerrainSource,
  {
    pose = poseOfPlacement(car.placement),
    registry,
    reach,
    from = { running: true },
    obstacles = NO_OBSTACLES,
    contactModel,
    port = createRapierPort({
      api,
      source,
      gravity: GRAVITY,
      // Only a real build's shape is read from content.
      ...(car.vehicle ? { registry: registry ?? sharedRegistry() } : { envelopes: hullEnvelopes }),
      ...(reach && { reach }),
      ...(contactModel && { contactModel: contactModelNamed(contactModel) }),
    }),
  }: {
    pose?: BodyPose;
    registry?: Registry;
    reach?: PatchReach;
    from?: PowertrainState | { running: boolean };
    contactModel?: ContactModelName;
    port?: RapierPort;
    obstacles?: ObstacleSource;
  } = {},
): Driven => {
  const { vehicle, model } = car;
  port.activate(
    vehicle
      ? { vehicleId: 1, vehicle, car: model, parked: parkedPlacementOf(vehicle, source.blockSize) }
      : madeUpBuild(model, car.placement),
    pose,
    obstacles,
  );
  const powertrain = powertrainFor(model, from);
  const step = (input: Partial<DriveInput> = {}) => stepAsOwner(port, powertrain, { ...IDLE_INPUT, ...input });
  return {
    port,
    car,
    powertrain,
    step,
    run: (steps, input = {}) => {
      let last = step(input);
      // A shift or a range change is one press; what else is asked stays held.
      const { shift: _shift, changeRange: _changeRange, ...held } = input;
      for (let done = 1; done < steps; done++) {
        last = step(held);
      }
      return last;
    },
  };
};

/**
 * Gives the moving car of `driven`, shaped as `from`, the shape of `to`, the same build standing otherwise, on the
 * colliders it has. Only the envelopes that differ are touched, each proven first.
 */
export const reshape = (driven: Driven, from: ParkedCar, to: ParkedCar): void => {
  const registry = sharedRegistry();
  const before = envelopesOf(registry, from.vehicle, from.model);
  const next = envelopesOf(registry, to.vehicle, to.model);
  const hulls = driven.port.envelopes().flatMap(({ collider }, index) => {
    const envelope = next[index]!;
    if (JSON.stringify(envelope.points) === JSON.stringify(before[index]!.points)) {
      return [];
    }
    const hull = carHull(api, envelope);
    if (!hull) {
      throw new Error(`${envelope.fittingId}/${envelope.part} has a flat shape`);
    }
    return [{ collider, hull }];
  });
  // Every hull is proven before the first collider takes one.
  for (const { collider, hull } of hulls) {
    driven.port.world()!.getCollider(collider).setShape(hull);
  }
};

/** The moving car's body, for a test that reads it, puts it somewhere or sends it somewhere. */
export const bodyOf = (driven: Driven) =>
  driven.port.world()!.getCollider(driven.port.envelopes()[0]!.collider).parent()!;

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
