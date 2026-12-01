import {
  add,
  clamp,
  cross,
  dot,
  FORWARD,
  LEFT,
  type Quaternion,
  rotate,
  scale,
  sub,
  toWorld,
  UP,
  type Vec3,
  vec,
} from './bodyFrame.ts';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS } from './contactModel.ts';
import type { DriveInput, WheelPose } from './driveInput.ts';
import { STEP_SECONDS } from './spikeWorld.ts';

/** The feel of the arcade car; every number is a tuning choice, none is derived from the build. */
const TUNING = {
  suspensionHz: 2.2,
  suspensionDamping: 0.8,
  /** Springs reach this far past a wheel's rolling radius before the car counts as airborne. */
  travelMetres: 0.35,
  /** Ground steeper than this from level is a wall, not something to drive on. */
  steepestDriveable: 0.5,
  engineAccel: 5,
  topSpeed: 10,
  /** Overall speed ceiling, falling included, above the throttle's own top speed. */
  maxSpeed: 25,
  reverseTopSpeed: 4,
  brakeDecel: 10,
  rollingDecel: 1.2,
  /** Below this speed, with no throttle, the car stays put: it has a parking hold, so it never creeps on a slope. */
  holdSpeed: 0.4,
  /** Lateral slip dies at this rate per second, from slow to fast; faster cars slide more. */
  gripSlow: 10,
  gripFast: 4,
  gripHandbrake: 1.2,
  gripFastSpeed: 12,
  yawMax: 1.5,
  yawKneeSpeed: 3,
  yawFalloffSpeed: 14,
  /** How strongly a front-heavy car turns less; a rear-heavy one turns more. */
  loadTransfer: 0.6,
  alignRate: 8,
  alignMaxRate: 3,
  /** No spring is softer than this fraction of the whole weight, so a lever rule never unloads a wheel entirely. */
  minLoadShare: 0.02,
  /** An edge is a ground that falls this far below the wheels. */
  dropLimitMetres: 1,
  edgeMarginMetres: 0.6,
  edgeStopMargin: 1.3,
  maxLookaheadMetres: 6,
} as const;

/**
 * Each wheel's share of the weight, spread evenly and then tilted along each ground axis until the shares balance on the
 * centre of mass, so a spring is as stiff as the load it carries and the springs do not pitch or roll a lopsided car.
 */
const staticLoadShares = (axles: readonly Vec3[], centreOfMass: Vec3): number[] => {
  const count = axles.length;
  const tilt = (axis: 0 | 2): number[] => {
    const mean = axles.reduce((sum, axle) => sum + axle[axis], 0) / count;
    const spread = axles.reduce((sum, axle) => sum + (axle[axis] - mean) ** 2, 0);
    const lever = spread > 0 ? (centreOfMass[axis] - mean) / spread : 0;
    return axles.map((axle) => lever * (axle[axis] - mean));
  };
  const alongX = tilt(0);
  const alongZ = tilt(2);
  const shares = axles.map((_, index) => Math.max(TUNING.minLoadShare, 1 / count + alongX[index]! + alongZ[index]!));
  const total = shares.reduce((sum, share) => sum + share, 0);
  return shares.map((share) => share / total);
};

const sign = (value: number): number => (value < 0 ? -1 : 1);

interface Frame {
  readonly q: Quaternion;
  readonly position: Vec3;
  readonly up: Vec3;
}

/** Whether a drop lies within stopping distance ahead of the nose and behind the tail. */
interface Edges {
  readonly forward: boolean;
  readonly behind: boolean;
}

interface Ground {
  readonly lengthMetres: number;
  readonly normal: Vec3;
}

/**
 * One rigid body that is kept on the ground rather than rolled on it. A ray under each wheel finds the ground and
 * springs hold the hull up; grip, yaw rate, speed and the refusal of drops are tuned curves applied to the velocity,
 * and pitch and roll are the ground's own. The weight placement shows only as a front-heavy car turning less, through
 * `loadTransfer`. It refuses to drive off a ledge that falls more than `dropLimitMetres` below the wheels: it cuts the
 * throttle and brakes so it stops short. It does not stop a car pushed or slid over an edge sideways.
 */
export const createArcadeModel = ({ api, world, body, car, groundKnownAt }: ContactContext): ContactModel => {
  const { Ray } = api;
  const { massKg } = car;
  const wheels = car.wheels.map(({ axle, rollingRadiusMetres, steered }) => ({
    axle,
    radius: rollingRadiusMetres,
    steered,
  }));
  let steer = 0;
  const spins = wheels.map(() => 0);
  const compression = wheels.map(() => 0);
  const loads = staticLoadShares(
    wheels.map(({ axle }) => axle),
    car.centreOfMass,
  ).map((share) => share * massKg);
  const stiffness = loads.map((load) => load * (2 * Math.PI * TUNING.suspensionHz) ** 2);
  const damping = loads.map((load, index) => 2 * TUNING.suspensionDamping * Math.sqrt(stiffness[index]! * load));
  const frontZ = Math.max(...wheels.map(({ axle }) => axle[2]));
  const rearZ = Math.min(...wheels.map(({ axle }) => axle[2]));
  const frontWeightShare = frontZ === rearZ ? 0.5 : clamp((car.centreOfMass[2] - rearZ) / (frontZ - rearZ), 0, 1);
  const groundedWheels = Math.max(2, Math.ceil(wheels.length / 2));
  const yawGain = 1 - TUNING.loadTransfer * (frontWeightShare - 0.5);

  const cast = (origin: Vec3, direction: Vec3, length: number): Ground | undefined => {
    const hit = world.castRayAndGetNormal(
      new Ray({ x: origin[0], y: origin[1], z: origin[2] }, { x: direction[0], y: direction[1], z: direction[2] }),
      length,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );
    return hit ? { lengthMetres: hit.timeOfImpact, normal: vec(hit.normal) } : undefined;
  };

  /** Whether the ground `distance` ahead along `heading` falls away. */
  const edgeAhead = (position: Vec3, up: Vec3, heading: Vec3, distance: number): boolean => {
    const probe = add(position, scale(heading, distance));
    if (!groundKnownAt({ x: probe[0], y: probe[1], z: probe[2] })) {
      return false;
    }
    const lift = 0.5;
    return (
      cast(
        add(probe, scale(up, lift)),
        scale(up, -1),
        lift + TUNING.dropLimitMetres + Math.max(...wheels.map(({ radius }) => radius)),
      ) === undefined
    );
  };

  /** Springs every wheel that finds drivable ground and returns the mean ground normal with how many found it. */
  const holdUp = (frame: Frame): { normal: Vec3; touching: number } => {
    let normalSum: Vec3 = [0, 0, 0];
    let touching = 0;
    const velocity = vec(body.linvel());
    const spin = vec(body.angvel());
    wheels.forEach(({ axle, radius }, index) => {
      const point = toWorld(frame.position, frame.q, axle);
      const ground = cast(point, scale(frame.up, -1), radius + TUNING.travelMetres);
      compression[index] = 0;
      if (!ground || ground.normal[1] < TUNING.steepestDriveable) {
        return;
      }
      const rest = radius + TUNING.travelMetres / 2;
      const pointVelocity = add(velocity, cross(spin, sub(point, frame.position)));
      const force = Math.max(
        0,
        stiffness[index]! * (rest - ground.lengthMetres) - damping[index]! * dot(pointVelocity, frame.up),
      );
      body.addForceAtPoint(
        { x: frame.up[0] * force, y: frame.up[1] * force, z: frame.up[2] * force },
        { x: point[0], y: point[1], z: point[2] },
        true,
      );
      compression[index] = rest - ground.lengthMetres;
      normalSum = add(normalSum, ground.normal);
      touching += 1;
    });
    return { normal: scale(normalSum, 1 / Math.max(1, touching)), touching };
  };

  /** Whether a drop lies within the distance this car needs to stop in, along `heading`, from `reach` ahead of the origin. */
  const dropWithin = (frame: Frame, heading: Vec3, reach: number, speedAlong: number): boolean => {
    const stopping = (Math.max(speedAlong, 0) ** 2 / (2 * TUNING.brakeDecel)) * TUNING.edgeStopMargin;
    const distance = Math.min(TUNING.maxLookaheadMetres, reach + TUNING.edgeMarginMetres + stopping);
    return edgeAhead(frame.position, frame.up, heading, distance);
  };

  /** The change in speed along the nose from the engine, as far as the top speed and a drop ahead allow. */
  const driving = (input: DriveInput, along: number, edge: Edges): number => {
    const direction = input.reverse ? -1 : 1;
    const blocked = direction > 0 ? edge.forward : edge.behind;
    const limit = direction > 0 ? TUNING.topSpeed : TUNING.reverseTopSpeed;
    const headroom = clamp(1 - (along * direction) / limit, 0, 1);
    return (blocked ? 0 : input.throttle * direction) * TUNING.engineAccel * headroom * STEP_SECONDS;
  };

  const slowing = (along: number, rate: number): number =>
    -sign(along) * Math.min(Math.abs(along), rate * STEP_SECONDS);

  /** The change in speed along the nose from the brakes, or from rolling drag and the parking hold when the car is let go. */
  const braking = (input: DriveInput, along: number): number => {
    if (input.brake > 0 || input.handbrake) {
      return slowing(along, TUNING.brakeDecel * Math.max(input.brake, input.handbrake ? 1 : 0));
    }
    if (input.throttle !== 0) {
      return 0;
    }
    return Math.abs(along) < TUNING.holdSpeed ? -along : slowing(along, TUNING.rollingDecel);
  };

  /** The extra braking that stops a car short of a drop it is moving towards. */
  const edgeStop = (along: number, edge: Edges): number =>
    (along > 0 && edge.forward) || (along < 0 && edge.behind) ? slowing(along, TUNING.brakeDecel * 1.5) : 0;

  /** How fast the car turns about the ground's normal, and the slow lean that lays its roll and pitch onto the ground. */
  const turning = (input: DriveInput, frame: Frame, normal: Vec3, along: number): Vec3 => {
    const speed = Math.abs(along);
    const yawCurve =
      TUNING.yawMax * (speed / (speed + TUNING.yawKneeSpeed)) * (1 - 0.6 * clamp(speed / TUNING.yawFalloffSpeed, 0, 1));
    const yaw = -input.steer * sign(along) * yawCurve * yawGain;
    const tilt = scale(cross(frame.up, normal), TUNING.alignRate);
    const tiltRate = Math.hypot(...tilt);
    const aligned = tiltRate > TUNING.alignMaxRate ? scale(tilt, TUNING.alignMaxRate / tiltRate) : tilt;
    return add(scale(normal, yaw), aligned);
  };

  /** The velocity no faster than the car can go, so a collision's push never launches it past what the tuning allows. */
  const capped = (velocity: Vec3): Vec3 => {
    const speed = Math.hypot(...velocity);
    return speed > TUNING.maxSpeed ? scale(velocity, TUNING.maxSpeed / speed) : velocity;
  };

  const gripRateOf = (input: DriveInput, along: number): number =>
    input.handbrake
      ? TUNING.gripHandbrake
      : TUNING.gripSlow + (TUNING.gripFast - TUNING.gripSlow) * clamp(Math.abs(along) / TUNING.gripFastSpeed, 0, 1);

  return {
    step(input: DriveInput) {
      body.resetForces(true);
      ({ steer } = input);
      const q = body.rotation();
      const frame: Frame = { q, position: vec(body.translation()), up: rotate(q, UP) };
      const forward = rotate(q, FORWARD);
      const left = rotate(q, LEFT);
      const { normal, touching } = holdUp(frame);
      const velocity = capped(vec(body.linvel()));
      body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
      const along = dot(velocity, forward);
      if (touching >= groundedWheels) {
        const edge = {
          forward: dropWithin(frame, forward, frontZ, along),
          behind: dropWithin(frame, scale(forward, -1), -rearZ, -along),
        };
        const deltaAcross = -dot(velocity, left) * (1 - Math.exp(-gripRateOf(input, along) * STEP_SECONDS));
        const next = add(
          velocity,
          add(
            scale(forward, driving(input, along, edge) + braking(input, along) + edgeStop(along, edge)),
            scale(left, deltaAcross),
          ),
        );
        body.setLinvel({ x: next[0], y: next[1], z: next[2] }, true);
        const spin = turning(input, frame, normal, along);
        body.setAngvel({ x: spin[0], y: spin[1], z: spin[2] }, true);
      }
      wheels.forEach((wheel, index) => {
        spins[index] = spins[index]! + (along / wheel.radius) * STEP_SECONDS;
      });
    },
    wheelPoses(): readonly WheelPose[] {
      return wheels.map(({ steered }, index) => ({
        steerRadians: steered ? -steer * MAX_STEER_RADIANS : 0,
        spinRadians: spins[index]!,
        suspensionMetres: compression[index]!,
      }));
    },
    dispose: () => undefined,
  };
};
