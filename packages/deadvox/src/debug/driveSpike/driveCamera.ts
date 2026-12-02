import type { Registry } from '@skelly/engine/content';
import { type PlacedFitting, placedFittings, type VehicleInstance } from '@skelly/engine/vehicles';
import { Euler, Matrix4, Quaternion, Spherical, Vector3 } from 'three';
import { DriveLook } from './driveLook.ts';
import { forwardOf, type Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** A camera pose in metres and the game's look angles; the caller converts it to the frame the view takes. */
export interface CameraPose {
  readonly position: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
}

/** A seated adult's eyes stand this far above the hips. */
const SEATED_EYE_METRES = 0.75;
/**
 * The chase camera hangs back and high, looking down at about 35 degrees, so the road ahead shows over the car
 * instead of behind it.
 */
const CHASE_BACK_METRES = 5;
const CHASE_UP_METRES = 4.5;
/** It looks at a point above the car's origin, so the car sits in the lower part of the view. */
const CHASE_AIM_UP_METRES = 1;
/** How quickly the chase camera catches up, as the time it takes to close most of the gap. */
const CHASE_LAG_SECONDS = 0.25;
/**
 * The look orbits the chase camera between these angles from straight up over its aim point: short of overhead, where
 * yaw would stop meaning a direction, and no lower than level with the aim point, which keeps it above flat ground.
 */
const CHASE_HIGHEST_POLAR = 0.15;
const CHASE_LOWEST_POLAR = Math.PI / 2;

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

/** What places a view on one drawn frame. */
interface ViewFrame {
  readonly car: Placement;
  /** The driver's eye in the vehicle frame; undefined for a build with no seat. */
  readonly eye: Vec3 | undefined;
  readonly look: DriveLook;
  readonly simSeconds: number;
}

/** One of the drive camera's views; it answers undefined for a car it cannot show. */
interface DriveView {
  readonly pose: (frame: ViewFrame) => CameraPose | undefined;
  /** Drops anything the view eases, so it next comes back straight in place. */
  readonly snap?: () => void;
}

/** The driver's eye, turned by the look about the car's own axes, so it rolls and pitches with the car. */
const SEAT_VIEW: DriveView = {
  pose: ({ car, eye, look }) => {
    if (!eye) {
      return;
    }
    const turn = new Quaternion().setFromEuler(new Euler(look.pitch, look.yaw, 0, 'YXZ'));
    const rotation = car.rotation.clone().multiply(FACING_FORWARD).multiply(turn);
    return { position: new Vector3(...eye).applyQuaternion(car.rotation).add(car.position), ...lookOf(rotation) };
  },
};

/**
 * Follows the car from behind on simulation time, so it holds still while the game is paused. The look orbits it
 * about the point it aims at, so turning the view is not delayed by the follow.
 */
const chaseView = () => {
  let at: Vector3 | undefined;
  return {
    pose: ({ car, look, simSeconds }: ViewFrame): CameraPose => {
      // Flattened, so a car pitching or rolling does not swing the camera.
      const heading = forwardOf(car.rotation).setY(0);
      const wanted = car.position
        .clone()
        .addScaledVector(heading.lengthSq() > 0 ? heading.normalize() : heading, -CHASE_BACK_METRES)
        .addScaledVector(UP, CHASE_UP_METRES);
      at = at ? at.lerp(wanted, 1 - Math.exp(-Math.max(0, simSeconds) / CHASE_LAG_SECONDS)) : wanted;
      const aim = car.position.clone().addScaledVector(UP, CHASE_AIM_UP_METRES);
      const orbit = new Spherical().setFromVector3(at.clone().sub(aim));
      orbit.theta += look.yaw;
      // Looking up lowers the camera; the look cannot push it past the limits, though the follow may leave it there.
      orbit.phi = Math.min(
        Math.max(orbit.phi, CHASE_LOWEST_POLAR),
        Math.max(Math.min(orbit.phi, CHASE_HIGHEST_POLAR), orbit.phi + look.pitch),
      );
      const position = aim.clone().add(new Vector3().setFromSpherical(orbit));
      return { position, ...lookAt(position, aim) };
    },
    snap: () => {
      at = undefined;
    },
  } satisfies DriveView;
};

/**
 * The views in the order one key cycles them, the first being the view a car is taken in. The base game drives in
 * first person only, which the seat view stands in for; the chase view is the spike's debugging aid, and third person
 * is for a mod to enable, so this list is the seam such a mod would extend.
 * @internal Exported for tests.
 */
export const DRIVE_CAMERA_MODES = ['seat', 'chase'] as const;

export type DriveCameraMode = (typeof DRIVE_CAMERA_MODES)[number];

/** The drive spike's camera: the view the player has cycled to, turned by the driver's free look. */
export class DriveCamera {
  readonly look: DriveLook;
  private readonly chase = chaseView();
  private readonly views: Readonly<Record<DriveCameraMode, DriveView>> = { seat: SEAT_VIEW, chase: this.chase };
  private at = 0;

  /** `radiansPerPixel` is the game's look sensitivity, which the free look turns by. */
  constructor(radiansPerPixel: number) {
    this.look = new DriveLook(radiansPerPixel);
  }

  get mode(): DriveCameraMode {
    return DRIVE_CAMERA_MODES[this.at]!;
  }

  /**
   * Moves to the next view, keeping the look, which is the driver's head and not the view's. The view comes back
   * straight in place, not easing over from where it was left.
   */
  cycle(): void {
    this.at = (this.at + 1) % DRIVE_CAMERA_MODES.length;
    this.views[this.mode].snap?.();
  }

  /** Puts every view straight in place and the look straight ahead, as when the car is put down somewhere new. */
  snap(): void {
    for (const view of Object.values(this.views)) {
      view.snap?.();
    }
    this.look.reset();
  }

  /**
   * The camera for a car at `car` moving at `speed` m/s, `simSeconds` after the previous call. A view the car cannot
   * show, such as the seat view of a build with no seat, falls back to the chase view, which every car can show.
   */
  view(car: Placement, eye: Vec3 | undefined, simSeconds: number, speed: number): CameraPose {
    this.look.settle(speed, simSeconds);
    const frame: ViewFrame = { car, eye, look: this.look, simSeconds };
    return this.views[this.mode].pose(frame) ?? this.chase.pose(frame);
  }
}
