import { Euler, Matrix4, Quaternion, Spherical, Vector3 } from 'three';
import { DriveLook } from './driveLook.ts';
import { FACING_FORWARD } from './driverSeat.ts';
import { forwardOf, type Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** A camera pose in metres and the game's look angles; the caller converts it to the frame the view takes. */
export interface CameraPose {
  readonly position: Vector3;
  readonly yaw: number;
  readonly pitch: number;
  readonly roll: number;
  /** The camera stands at the driver's own eyes, so the view must not show the driver's head around it. */
  readonly ownEyes?: true;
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

/**
 * A look at the pedals stands aside from their middle toward the build's centre line, low and back, so it sees them
 * from beside the driver's legs and under what stands between the seats, rather than over the knees.
 */
const PEDALS_ASIDE_METRES = 0.63;
const PEDALS_UP_METRES = -0.05;
const PEDALS_BACK_METRES = 0.43;

/** Where a look at pedals whose middle is at `pedals`, in the vehicle frame, stands. */
export const pedalsVantage = ([x, y, z]: Vec3): Vec3 => [
  x - Math.sign(x) * PEDALS_ASIDE_METRES,
  y + PEDALS_UP_METRES,
  z - PEDALS_BACK_METRES,
];

/** The driver's eye in the vehicle frame, above where the driver's hips rest. */
export const driverEyeOf = ([x, y, z]: Vec3): Vec3 => [x, y + SEATED_EYE_METRES, z];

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
    return {
      position: new Vector3(...eye).applyQuaternion(car.rotation).add(car.position),
      ...lookOf(rotation),
      ownEyes: true,
    };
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
  /** Where `showFrom` stood the seat view instead of the driver's eye, until the view is cycled or snapped. */
  private vantage: Vec3 | undefined;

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
    this.vantage = undefined;
  }

  /** Moves to the view named `mode`, as cycling to it would. */
  show(mode: DriveCameraMode): void {
    this.at = DRIVE_CAMERA_MODES.indexOf(mode);
    this.views[mode].snap?.();
    this.vantage = undefined;
  }

  /** Aim the seat view at `target`, in the vehicle frame, without adding a view to the camera cycle. */
  showPoint(eye: Vec3, target: Vec3): void {
    this.show('seat');
    const { x, y, z } = new Vector3(...target).sub(new Vector3(...eye));
    this.look.yaw = Math.atan2(x, z);
    this.look.pitch = Math.atan2(y, Math.hypot(x, z));
  }

  /** Aim the seat view between the steering column pins. */
  showWheel(eye: Vec3, { from, to }: { from: Vec3; to: Vec3 }): void {
    const hub = new Vector3(...from).lerp(new Vector3(...to), 0.5);
    this.showPoint(eye, [hub.x, hub.y, hub.z]);
  }

  /**
   * Stands the seat view at `from` and aims it at `target`, both in the vehicle frame, without adding a view to the
   * camera cycle: a look at the cab's own controls, which the driver's body hides from the driver's eye.
   */
  showFrom(from: Vec3, target: Vec3): void {
    this.showPoint(from, target);
    this.vantage = from;
  }

  /** Puts every view straight in place and the look straight ahead, as when the car is put down somewhere new. */
  snap(): void {
    for (const view of Object.values(this.views)) {
      view.snap?.();
    }
    this.look.reset();
    this.vantage = undefined;
  }

  /**
   * The camera for a car at `car` moving at `speed` m/s, `simSeconds` after the previous call. A view the car cannot
   * show, such as the seat view of a build with no seat, falls back to the chase view, which every car can show.
   */
  view(car: Placement, eye: Vec3 | undefined, simSeconds: number, speed: number): CameraPose {
    if (this.vantage) {
      // No driver's head stands here, so neither does the driver's narrowing attention nor a head to leave out.
      const { ownEyes: _, ...pose } = SEAT_VIEW.pose({ car, eye: this.vantage, look: this.look, simSeconds })!;
      return pose;
    }
    this.look.settle(speed, simSeconds);
    const frame: ViewFrame = { car, eye, look: this.look, simSeconds };
    return this.views[this.mode].pose(frame) ?? this.chase.pose(frame);
  }
}
