// One car on the game's port, held as a probe holds it: an input that stays until changed, and readings between steps.
// `driveCar` steps it, as the motion owner does.

import { atan2Of } from '@skelly/engine/math';
import {
  type CarModel,
  type DriveInput,
  type DriveReading,
  IDLE_INPUT,
  type MotionStep,
  type ParkedPlacement,
  type Powertrain,
  type WheelPose,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import type { ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { FORWARD } from '../src/vehicleMotion/frameAxes.ts';
import type { PatchReach, TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { bodyOf, type DrivableCar, type Driven, driveCar, poseOfPlacement } from './vehicleRapierSupport.ts';
import { GRAVITY } from './vehicleTestSupport.ts';

/** A car nobody drives holds itself with the handbrake, so one left on a slope stays where it was left. */
export const PARKED_INPUT: DriveInput = { ...IDLE_INPUT, handbrake: true };

/** How much harder another gear must pull before the bench shifts a manual box for a probe. */
const BENCH_SHIFT_MARGIN = 0.05;

/** `model` with a manual gearbox turned into an automatic one of the same gears. */
export const shiftedByBench = (model: CarModel): CarModel => {
  const gearbox = model.drive?.gearbox;
  if (!(model.drive && gearbox?.shift === 'manual')) {
    return model;
  }
  const { ratios, reverseRatio } = gearbox;
  return {
    ...model,
    drive: { ...model.drive, gearbox: { shift: 'automatic', ratios, reverseRatio, shiftMargin: BENCH_SHIFT_MARGIN } },
  };
};

/** The car between two steps, as its body has it. */
export interface CarPose {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly rotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number };
  /** The bearing of the car's ground velocity, as `Math.atan2(vx, vz)`. */
  readonly heading: number;
  readonly velocity: { readonly x: number; readonly y: number; readonly z: number };
  readonly speed: number;
  readonly angularSpeed: number;
  readonly angularVelocity: { readonly x: number; readonly y: number; readonly z: number };
}

/** How a car is set on the bench. */
export interface SetDown {
  /** Where, instead of where the car is parked. */
  readonly placement?: ParkedPlacement;
  /** How far above that place it starts, so that it comes down onto its wheels. */
  readonly lift?: number;
  readonly contactModel?: ContactModelName;
  /** As its driver finds it, rather than with its engine running. */
  readonly stopped?: boolean;
}

export interface BenchOptions {
  readonly source: TerrainSource;
  /** Leave a manual gearbox to the input's shifts; otherwise the bench turns it into an automatic one. */
  readonly handShifted?: boolean;
  readonly reach?: PatchReach;
}

const lengthOf = ({ x, y, z }: { x: number; y: number; z: number }): number => Math.sqrt(x * x + y * y + z * z);

export class VehicleBench {
  /** What the driver asks of the car from the next step on. */
  driveInput: DriveInput = IDLE_INPUT;
  /** What the last step gave; none before the first. */
  last: MotionStep | undefined;
  private readonly options: BenchOptions;
  private car: DrivableCar | undefined;
  private driven: Driven | undefined;

  constructor(options: BenchOptions) {
    this.options = options;
  }

  addCar(car: DrivableCar, { placement = car.placement, lift = 0, contactModel, stopped = false }: SetDown = {}): void {
    this.car = this.options.handShifted ? car : { ...car, model: shiftedByBench(car.model) };
    this.setDown(placement, lift, contactModel, { running: !stopped });
  }

  /** Parks the car and takes it up again at `placement`, at rest; its gearbox and engine stay as they are. */
  moveCar({ placement = this.car!.placement, lift = 0, contactModel }: Omit<SetDown, 'stopped'>): void {
    const from = this.powertrain?.state() ?? { running: false };
    this.driven!.port.release();
    this.setDown(placement, lift, contactModel, from);
  }

  private setDown(
    placement: ParkedPlacement,
    lift: number,
    contactModel: ContactModelName | undefined,
    from: Parameters<typeof driveCar>[2] extends { from?: infer F } | undefined ? F : never,
  ): void {
    const { source, reach } = this.options;
    this.last = undefined;
    this.driven = driveCar(this.car!, source, {
      pose: poseOfPlacement(placement, lift),
      from,
      ...(contactModel && { contactModel }),
      ...(reach && { reach }),
    });
  }

  /** Steps the car once under `driveInput`, whose shift, range or lock change is one press and so is spent by the step. */
  step(): MotionStep {
    this.last = this.driven!.step(this.driveInput);
    const { shift, changeRange, changeLocks, releaseLocks, ...held } = this.driveInput;
    if ([shift, changeRange, changeLocks, releaseLocks].some((press) => press !== undefined)) {
      this.driveInput = held;
    }
    return this.last;
  }

  get port() {
    return this.driven!.port;
  }

  get powertrain(): Powertrain | undefined {
    return this.driven?.powertrain;
  }

  /** The car's body, for a test that sends it somewhere. */
  body() {
    return bodyOf(this.driven!);
  }

  carPose(): CarPose {
    const body = this.body();
    const { x, y, z } = body.translation();
    const { x: vx, y: vy, z: vz } = body.linvel();
    const { x: wx, y: wy, z: wz } = body.angvel();
    const velocity = { x: vx, y: vy, z: vz };
    const angularVelocity = { x: wx, y: wy, z: wz };
    return {
      position: { x, y, z },
      rotation: body.rotation(),
      heading: atan2Of(vx, vz),
      velocity,
      speed: lengthOf(velocity),
      angularSpeed: lengthOf(angularVelocity),
      angularVelocity,
    };
  }

  /** The wheels as the last step posed them; none before the first. */
  wheelPoses(): readonly WheelPose[] {
    return this.last?.wheels ?? [];
  }

  driveReading(): DriveReading | undefined {
    return this.last?.reading;
  }

  /** The speed a speedometer shows, in metres a second, below none astern. */
  speedometerSpeed(): number {
    if (this.last?.roadSpeed !== undefined) {
      return this.last.roadSpeed;
    }
    const { rotation, velocity } = this.carPose();
    const nose = new Vector3(...FORWARD).applyQuaternion(
      new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w),
    );
    return nose.dot(new Vector3(velocity.x, velocity.y, velocity.z));
  }

  clutchEngagement(): number {
    return this.powertrain?.selected.clutchEngagement ?? 1;
  }

  /**
   * Leans the ground under the car to the side by `grade`, rise over run, as a tilt table does: gravity is leaned
   * instead of the terrain, which keeps the grade exact and free of voxel seams. A model that reads the ground's
   * steepness from the world's up takes the tilted ground for level.
   */
  lean(grade: number): void {
    const across = 1 / Math.sqrt(1 + grade * grade);
    this.port.world()!.gravity = { x: 0, y: -GRAVITY * across, z: -GRAVITY * grade * across };
  }

  dispose(): void {
    this.driven?.port.release();
    this.driven = undefined;
  }
}
