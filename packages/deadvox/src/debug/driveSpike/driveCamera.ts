import type { Registry } from '@skelly/engine/content';
import { type PlacedFitting, placedFittings, type VehicleInstance } from '@skelly/engine/vehicles';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { forwardOf, type Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** A camera pose in metres and the game's look angles; the caller converts it to the frame the view takes. */
export interface CameraPose {
  readonly position: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
}

export type DriveCameraMode = 'chase' | 'seat';

/** A seated adult's eyes stand this far above the hips. */
const SEATED_EYE_METRES = 0.75;
/** The chase camera hangs back and up far enough to show the whole car and the road just ahead of it. */
const CHASE_BACK_METRES = 6;
const CHASE_UP_METRES = 2.2;
/** It looks at a point above the car's origin, so the car sits in the lower part of the view. */
const CHASE_AIM_UP_METRES = 1;
/** How quickly the chase camera catches up, as the time it takes to close most of the gap. */
const CHASE_LAG_SECONDS = 0.25;

const UP = new Vector3(0, 1, 0);
/** The vehicle frame faces +z and the camera looks down its own −z, so a seated eye turns half a turn about up. */
const FACING_FORWARD = new Quaternion().setFromAxisAngle(UP, Math.PI);

const distance = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * The driver's eye in the vehicle frame: above the hips of the seat nearest a steering control, as the steering wheel
 * makes a seat the driver's. A build with none seats its driver in the frontmost seat.
 */
export const driverEyeOf = (registry: Registry, vehicle: VehicleInstance): Vec3 | undefined => {
  const placed = placedFittings(registry, vehicle);
  const controls = placed.filter(({ capabilities }) => capabilities.includes('steering_control'));
  const reach = (candidate: PlacedFitting): number =>
    controls.length > 0
      ? Math.min(...controls.map(({ centreOfMass }) => distance(candidate.centreOfMass, centreOfMass)))
      : -candidate.centreOfMass[2];
  const seat = placed
    .filter(({ capabilities }) => capabilities.includes('seat'))
    .reduce<PlacedFitting | undefined>((best, next) => (best && reach(best) <= reach(next) ? best : next), undefined);
  if (!seat) {
    return undefined;
  }
  const [x, y, z] = seat.datums.hips ?? seat.centreOfMass;
  return [x, y + SEATED_EYE_METRES, z];
};

/** The look that turns a camera by `rotation`, in the order the game's camera applies it. */
const lookOf = (rotation: Quaternion): Pick<CameraPose, 'yaw' | 'pitch' | 'roll'> => {
  const { x, y, z } = new Euler().setFromQuaternion(rotation, 'YXZ');
  return { yaw: y, pitch: x, roll: z };
};

/** The look of a camera at `from` aimed at `to`, kept level as the game's camera is. */
const lookAt = (from: Vector3, to: Vector3): Pick<CameraPose, 'yaw' | 'pitch' | 'roll'> =>
  lookOf(new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(from, to, UP)));

/**
 * The drive spike's two cameras. The chase camera is a debugging aid only: the game itself is first person, which
 * the seat view stands in for. The chase camera eases toward its place on simulation time, so it holds still while
 * the game is paused.
 */
export class DriveCamera {
  mode: DriveCameraMode = 'chase';
  private chase: Vector3 | undefined;

  /** Switches views; the chase camera comes back straight in place, not easing over from where it was left. */
  toggle(): void {
    this.mode = this.mode === 'chase' ? 'seat' : 'chase';
    this.snap();
  }

  /** Puts the chase camera straight in place, as when the car is put down somewhere new. */
  snap(): void {
    this.chase = undefined;
  }

  /** The camera for a car at `car`, `simSeconds` after the previous call; the seat view needs the driver's eye. */
  view(car: Placement, eye: Vec3 | undefined, simSeconds: number): CameraPose {
    if (this.mode === 'seat' && eye) {
      const rotation = car.rotation.clone().multiply(FACING_FORWARD);
      return { position: new Vector3(...eye).applyQuaternion(car.rotation).add(car.position), ...lookOf(rotation) };
    }
    // Flattened, so a car pitching or rolling does not swing the camera.
    const heading = forwardOf(car.rotation).setY(0);
    const wanted = car.position
      .clone()
      .addScaledVector(heading.lengthSq() > 0 ? heading.normalize() : heading, -CHASE_BACK_METRES)
      .addScaledVector(UP, CHASE_UP_METRES);
    this.chase = this.chase
      ? this.chase.lerp(wanted, 1 - Math.exp(-Math.max(0, simSeconds) / CHASE_LAG_SECONDS))
      : wanted;
    const aim = car.position.clone().addScaledVector(UP, CHASE_AIM_UP_METRES);
    return { position: this.chase.clone(), ...lookAt(this.chase, aim) };
  }
}
