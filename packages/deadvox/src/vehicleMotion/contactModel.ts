import { PHYSICS_RATE } from '@skelly/engine/session';
import type { CarModel, DriveInput, DriveReading, Powertrain, WheelPose } from '@skelly/engine/vehicles';
import type { RapierApi } from '../core/rapier.ts';
import type { ArcadeState } from './arcadeModel.ts';
import type { RaycastState } from './raycastModel.ts';

/** What vehicle motion takes from the Rapier seam: the world, bodies, shapes and rays a contact model builds with. */
export type MotionApi = Pick<
  RapierApi,
  'World' | 'RigidBodyDesc' | 'ColliderDesc' | 'ShapeType' | 'TriMeshFlags' | 'Ray' | 'Cylinder'
>;
export type MotionWorld = InstanceType<MotionApi['World']>;
export type MotionBody = ReturnType<MotionWorld['createRigidBody']>;

/** What a contact model is given when it takes over a car: the world, the car's body in it and the build it came from. */
export interface ContactContext {
  readonly api: MotionApi;
  readonly world: MotionWorld;
  readonly body: MotionBody;
  readonly car: CarModel;
  /** The downward acceleration of the world the car is in, whichever way a probe leans it. */
  readonly gravity: number;
  /**
   * The car's gearbox and engine, for a build that has them. They are the car's and not the model's, so the gear and a
   * stopped engine outlast the model when the car is set down again.
   */
  readonly powertrain: Powertrain | undefined;
  /** How far each wheel was drawn turned by the model this one replaces; a drawing only, which no step reads. */
  readonly drawnSpins?: readonly number[];
  /** Whether the terrain built around the car reaches `point`; beyond it a ray that finds no ground proves nothing. */
  readonly groundKnownAt: (point: { readonly x: number; readonly y: number; readonly z: number }) => boolean;
}

/** The length of one physics step, which every model's push and every world's timestep share. */
export const STEP_SECONDS = 1 / PHYSICS_RATE;

/** How far the steered wheels turn at full lock. */
export const MAX_STEER_RADIANS = 0.5;

/**
 * What a contact model keeps between steps, as plain data. It includes what the last step left for drawing and reading:
 * a step that waits for new ground runs no model step that would write those again.
 */
export type ContactState = RaycastState | ArcadeState;

/** Narrows `state` to the model that is to take it back; another model's state means the save names the wrong one. */
export const stateOfModel = <Name extends ContactState['model']>(
  state: ContactState,
  model: Name,
): Extract<ContactState, { readonly model: Name }> => {
  if (state.model !== model) {
    throw new Error(`A ${state.model} model's state cannot be taken back by a ${model} model`);
  }
  return state as Extract<ContactState, { readonly model: Name }>;
};

/**
 * How a car meets the ground and answers the driver. The world calls `step` once before each Rapier step; the model
 * pushes on the body and the solver does the rest. Models are interchangeable on one body,
 * so one drive can be compared across them.
 */
export interface ContactModel {
  step: (input: DriveInput) => void;
  /** How fast each wheel turns, in radians a second, indexed like `CarModel.wheels`; a shift is judged by it. */
  wheelSpeeds: () => readonly number[];
  /** Whether a loaded wheel's ground on the last step pushed the car more up than sideways. */
  bearing?: () => boolean;
  /** Where each wheel is drawn, indexed like `CarModel.wheels`. */
  wheelPoses: () => readonly WheelPose[];
  /** The gear and engine speed of the last step, for a model whose build has a powertrain. */
  driveReading?: () => DriveReading | undefined;
  /**
   * The road speed the driven wheels turn the gearbox at, in metres a second along the nose, as a speedometer reads it;
   * see `Powertrain`, `roadSpeed`. None for a model whose wheels do not turn of their own, or a build with no drive.
   */
  roadSpeed?: () => number | undefined;
  /** The model's state between two steps. */
  state: () => ContactState;
  /** Takes back what `state` gave, on a model just made for the same car and body. */
  restore: (state: ContactState) => void;
}

export type ContactModelFactory = (context: ContactContext) => ContactModel;
