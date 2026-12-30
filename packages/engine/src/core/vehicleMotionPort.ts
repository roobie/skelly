/**
 * What the owner of a moving build (`packages/engine/src/game/vehicleMotion.ts`, `VehicleMotion`) asks of the physics
 * that moves it, and what a save keeps of one. A product supplies the port, so the engine depends on no solver.
 */
import type { CarModel } from './vehicleCarModel.ts';
import type { DriveControlsState, DriveInput, WheelPose } from './vehicleDriveInput.ts';
import type { DriveReading, Powertrain } from './vehicleDriveline.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import type { ObstacleSource } from './vehicleObstacles.ts';
import type { BodyPose, ParkedPlacement } from './vehiclePose.ts';
import type { RestState } from './vehicleRest.ts';

/** The build a port moves. While it moves only the pose of its parts changes, through `reshape`. */
export interface MovingBuild {
  readonly vehicleId: number;
  readonly vehicle: VehicleInstance;
  readonly car: CarModel;
  readonly parked: ParkedPlacement;
}

export interface Velocity {
  /** World metres a second. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface MotionStepRequest {
  /**
   * What the driver holds this step. Its shift and change of range have already reached the powertrain, so it carries
   * neither.
   */
  readonly input: DriveInput;
  /** None for a build whose links reach no wheel. The port drives it; the owner saves it. */
  readonly powertrain: Powertrain | undefined;
  readonly stepSimSeconds: number;
}

export interface MotionStep {
  readonly pose: BodyPose;
  readonly velocity: Velocity;
  /** Whether something holds the build up, so it could be left standing at this pose. */
  readonly heldUp: boolean;
  readonly wheels: readonly WheelPose[];
  readonly reading?: DriveReading;
  /** What the driven wheels turn the gearbox at, as a road speed; none where the model spins no wheels. */
  readonly roadSpeed?: number;
}

export interface VehicleMotionPort {
  /** Names the model, so a save is continued only by the model that took it. */
  readonly contactModel: string;
  /** Builds the body at rest at `pose`, among `obstacles`. */
  readonly activate: (build: MovingBuild, pose: BodyPose, obstacles: ObstacleSource) => void;
  /** Moves the active build by one physics step. */
  readonly step: (request: MotionStepRequest) => MotionStep;
  /**
   * Gives the active build the shape of `vehicle`, the same parts posed otherwise, between two steps: its body, mass,
   * motion and contact history are kept. Refused, where the new shape would go into what stands about it, nothing
   * changes.
   */
  readonly reshape: (vehicleId: number, vehicle: VehicleInstance) => 'inTheWay' | undefined;
  /**
   * Takes what the parts of the active build can do now, from the next step on: its body, its solver and what the
   * contact model holds between steps are kept. `car` has the wheels of the one it replaces.
   */
  readonly refit: (car: CarModel) => void;
  /** How fast each wheel of the active build turns, indexed like its car model's, which a shift is judged by. */
  readonly wheelSpeeds: () => readonly number[];
  /** Everything the active build needs to continue exactly, as plain JSON. */
  readonly snapshot: () => unknown;
  /** Puts back what `snapshot` gave, after `activate`; throws on a state it cannot read. */
  readonly restore: (state: unknown) => void;
  /**
   * The columns, by chunk column, that the next step of a build at `pose` may read. It is also asked of a build not yet
   * activated, at its parked pose.
   */
  readonly groundNeeded: (pose: BodyPose, velocity: Velocity) => readonly (readonly [number, number])[];
  /** Drops the active build. */
  readonly release: () => void;
}

/** What a save holds of the one build that is moving, besides what the build itself carries. */
export interface VehicleMotionState {
  readonly vehicleId: number;
  readonly contactModel: string;
  /** The port's own state (`VehicleMotionPort.snapshot`). */
  readonly port: unknown;
  readonly pose: BodyPose;
  readonly velocity: Velocity;
  readonly rest?: RestState;
  /** The last pose where something held the build up; the first is where it started. */
  readonly lastHeldUp: BodyPose;
  /** How many steps the build has moved since its driver died. */
  readonly deadSteps: number;
}

/** What a save holds of the driver's hands and feet. */
export interface DriverState {
  readonly controls: DriveControlsState;
  /** The build whose wheel the controls are at, and whose handbrake lever they hold. */
  readonly atWheel?: number;
  /** The input sampled on the last player tick, which the next physics step consumes. */
  readonly pending?: DriveInput;
  /** Set while the starter key stays down after the car refused it, so one press says why once. */
  readonly starterRefused?: true;
}
