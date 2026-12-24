import { sinCosOf } from '@skelly/engine/math';
import {
  axlesOf,
  type DriveInput,
  type DriveReading,
  driveRequest,
  IDLE_INPUT,
  idleFor,
  passCommands,
  readingNow,
  resistanceOf,
  restingLoadShares,
  STRAIGHT_AHEAD,
  stanceOf,
  standingAtRest,
  steersByTracks,
  tracksAsBody,
  type WheelPose,
  wheelbaseOf,
} from '@skelly/engine/vehicles';
import { MathUtils, Quaternion, Vector3 } from 'three';
import {
  type ContactContext,
  type ContactModel,
  MAX_STEER_RADIANS,
  STEP_SECONDS,
  stateOfModel,
} from './contactModel.ts';
import { FORWARD, LEFT, UP } from './frameAxes.ts';

const { clamp } = MathUtils;

/**
 * The arcade model between steps. What moves the car is all in the body; this is what the last step left for drawing and
 * reading. How far each wheel has turned is only drawn, so it is not kept.
 */
export interface ArcadeState {
  readonly model: 'arcade';
  /** What the last step was asked to steer. */
  readonly steer: number;
  readonly wheels: readonly { readonly offset: number; readonly grounded: boolean; readonly pressing: number }[];
  readonly reading: DriveReading | null;
}

/** Whether the centre of mass stands over the ground the standing wheels cover, so that they can hold the hull level. */
const standsOnWheels = ({ wheels, centreOfMass }: ContactContext['car']): boolean => {
  if (wheels.length === 0) {
    return false;
  }
  const { leftDown, rightDown, noseUp, noseDown } = stanceOf(wheels, centreOfMass);
  return Math.min(leftDown, rightDown, noseUp, noseDown) > 0;
};

/** A step across both ground axes, far smaller than any cell, that takes a point off a line of grid nodes. */
const OFF_GRID_NUDGE = new Vector3(0.01, 0, 0.01);

/**
 * The feel of the arcade car; every number is a tuning choice, none is derived from the build.
 *
 * @internal Exported for tests, which hold the model to the deceleration it states.
 */
export const ARCADE_TUNING = {
  suspensionHz: 2.2,
  suspensionDamping: 0.8,
  /** Springs reach this far past a wheel's rolling radius before the car counts as airborne. */
  travelMetres: 0.35,
  /** Ground steeper than this from level is a wall, not something to drive on. */
  steepestDriveable: 0.5,
  brakeDecel: 10,
  /**
   * The most the engine's torque moves the car, either way. This model has no tyre to slip, so the stand-in for grip is
   * a flat limit rather than a friction circle on each wheel; the raycast model has the circle.
   */
  tractionAccel: 5,
  /** Below this speed over the ground, with no throttle, the car stays put: it has a parking hold, so it never creeps. */
  holdSpeed: 0.4,
  /** Lateral slip dies at this rate per second, from slow to fast; faster cars slide more. */
  gripSlow: 10,
  gripFast: 4,
  gripHandbrake: 1.2,
  gripFastSpeed: 12,
  /** The most a wheeled car turns, whatever its steer, speed, wheelbase and weight placement. */
  yawMax: 1.5,
  yawFalloffSpeed: 14,
  /** The share of the yaw rate lost by `yawFalloffSpeed`. */
  yawFalloff: 0.6,
  /** How fast a build that steers by its tracks turns with them run full against each other, at any speed and at rest. */
  trackYawMax: 0.7,
  /** How strongly a front-heavy car turns less; a rear-heavy one turns more. */
  loadTransfer: 0.6,
  alignRate: 8,
  alignMaxRate: 3,
  /** An edge is a ground that falls this far below the wheels. */
  dropLimitMetres: 1,
  edgeMarginMetres: 0.6,
  edgeStopMargin: 1.3,
  /** How high above the ground the drop probe starts, so it reads ground that rises as well as ground that falls. */
  edgeProbeLiftMetres: 0.5,
  /** How much harder than the brake the car slows when it is moving towards a drop. */
  edgeBrakeFactor: 1.5,
  maxLookaheadMetres: 6,
} as const;

const tanOf = (angle: number): number => {
  const { sin, cos } = sinCosOf(angle);
  return sin / cos;
};

const sign = (value: number): number => (value < 0 ? -1 : 1);

/** The body's pose and its own axes, in the world. */
interface Frame {
  readonly q: Quaternion;
  readonly position: Vector3;
  readonly up: Vector3;
  readonly forward: Vector3;
  readonly left: Vector3;
}

/** Whether a drop lies within stopping distance ahead of the nose and behind the tail. */
interface Edges {
  readonly forward: boolean;
  readonly behind: boolean;
}

interface Ground {
  readonly lengthMetres: number;
  readonly normal: Vector3;
}

const vectorOf = ({ x, y, z }: { readonly x: number; readonly y: number; readonly z: number }): Vector3 =>
  new Vector3(x, y, z);

const frameOf = (body: ContactContext['body']): Frame => {
  const { x, y, z, w } = body.rotation();
  const q = new Quaternion(x, y, z, w);
  return {
    q,
    position: vectorOf(body.translation()),
    up: new Vector3(...UP).applyQuaternion(q),
    forward: new Vector3(...FORWARD).applyQuaternion(q),
    left: new Vector3(...LEFT).applyQuaternion(q),
  };
};

/**
 * One rigid body that is kept on the ground rather than rolled on it. A ray under each wheel finds the ground and
 * springs hold the hull up; grip, yaw rate, speed and the refusal of drops are tuned curves applied to the velocity,
 * and pitch and roll are the ground's own for a build that stands on its wheels (`leaning`). The weight placement
 * shows only as a front-heavy car turning less, through `loadTransfer`. With no throttle, a car slower over the ground
 * than `holdSpeed` is held still in every direction, so it does not creep down a slope that lies along or across it. It
 * refuses to drive off a ledge that falls more than `dropLimitMetres` below the wheels: it cuts the throttle and brakes
 * so it stops short. It does not stop a car pushed or slid over an edge sideways.
 */
export const createArcadeModel = (context: ContactContext): ContactModel => {
  // The powertrain is read from the context each time: the port makes a model before it has one to hand over.
  const { api, world, body, car, gravity, groundKnownAt } = context;
  const { Ray } = api;
  const { massKg } = car;
  const resistance = resistanceOf(car, gravity);
  const byTracks = steersByTracks(car);
  const level = standsOnWheels(car);
  const idle = idleFor(car);
  let reading: DriveReading | undefined;
  /** Whether a wheel's ground on the last step pushed the car more up than sideways. */
  let bearing = false;
  const astern = (): boolean => context.powertrain?.astern ?? false;
  const wheels = car.wheels.map(({ axle, rollingRadiusMetres, steered }) => ({
    axle: new Vector3(...axle),
    radius: rollingRadiusMetres,
    steered,
  }));
  let steer = 0;
  const spins = wheels.map(() => 0);
  const offsets = wheels.map(() => -ARCADE_TUNING.travelMetres);
  const grounded = wheels.map(() => false);
  const pressings = wheels.map(() => 0);
  const loads = restingLoadShares(car.wheels, car.centreOfMass).map((share) => share * massKg);
  const stiffness = loads.map(
    (load) => load * (2 * Math.PI * ARCADE_TUNING.suspensionHz) * (2 * Math.PI * ARCADE_TUNING.suspensionHz),
  );
  const damping = loads.map((load, index) => 2 * ARCADE_TUNING.suspensionDamping * Math.sqrt(stiffness[index]! * load));
  const frontZ = Math.max(...wheels.map(({ axle }) => axle.z));
  const rearZ = Math.min(...wheels.map(({ axle }) => axle.z));
  // Axles that grip alike balance about their mean, so a car is front-heavy by how far its weight sits ahead of that:
  // the middle of its first and last axles would put a tandem rear's balance too far back, and the mean of its tyres
  // would count twin tyres twice.
  const axleStations = axlesOf(car).map((axle) => wheels[axle[0]!]!.axle.z);
  const axlesMidZ = axleStations.reduce((sum, z) => sum + z, 0) / axleStations.length;
  const frontHeaviness = frontZ === rearZ ? 0 : clamp((car.centreOfMass[2] - axlesMidZ) / (frontZ - rearZ), -0.5, 0.5);
  // Half of the wheels that stand at rest: a track's rise to its sprocket and idler never reaches level ground.
  const groundedWheels = Math.max(2, Math.ceil(standingAtRest(car.wheels).filter(Boolean).length / 2));
  const wheelbase = wheelbaseOf(car);
  // A car left on one axle has no wheelbase to turn about, and one short of every steered wheel nothing to turn it.
  const steers = wheelbase > 0 && wheels.some(({ steered }) => steered);
  const yawGain = 1 - ARCADE_TUNING.loadTransfer * frontHeaviness;
  const tallestWheel = Math.max(...wheels.map(({ radius }) => radius));

  /** Every wheel rolling at `along` over the ground, in radians a second. */
  const speedsAt = (along: number): number[] => wheels.map(({ radius }) => along / radius);

  const cast = (origin: Vector3, direction: Vector3, length: number): Ground | undefined => {
    const hit = world.castRayAndGetNormal(
      new Ray(origin, direction),
      length,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );
    return hit ? { lengthMetres: hit.timeOfImpact, normal: vectorOf(hit.normal) } : undefined;
  };

  /** Whether the ground `distance` ahead along `heading` falls away. */
  const edgeAhead = ({ position, up }: Frame, heading: Vector3, distance: number): boolean => {
    const probe = position.clone().addScaledVector(heading, distance);
    if (!groundKnownAt(probe)) {
      return false;
    }
    const lift = ARCADE_TUNING.edgeProbeLiftMetres;
    const reach = lift + ARCADE_TUNING.dropLimitMetres + tallestWheel;
    const down = up.clone().negate();
    const from = probe.addScaledVector(up, lift);
    // A ray straight down that lands exactly on a seam between terrain shapes can slip through, so a miss is a drop
    // only when a ray just off every grid line misses too.
    return cast(from, down, reach) === undefined && cast(from.add(OFF_GRID_NUDGE), down, reach) === undefined;
  };

  /**
   * The drivable ground within `reach` of a spring at `point`, the ray looking along body down. A leaning hull's spring
   * is measured along the ground's normal, so it takes hold by that distance too: by its ray's own length it would
   * start already pressed, with energy nothing put in. It holds only while the hull is no further from the ground's own
   * up than the steepest drivable ground is from level, which also bounds the ray.
   */
  const springGround = (frame: Frame, point: Vector3, reach: number): Ground | undefined => {
    const down = frame.up.clone().negate();
    const ground = cast(point, down, level ? reach : reach / ARCADE_TUNING.steepestDriveable);
    if (!ground || ground.normal.y < ARCADE_TUNING.steepestDriveable) {
      return undefined;
    }
    const lean = frame.up.dot(ground.normal);
    return level || (lean >= ARCADE_TUNING.steepestDriveable && ground.lengthMetres * lean <= reach)
      ? ground
      : undefined;
  };

  /**
   * Springs every wheel that finds drivable ground and returns the mean ground normal with how many found it. A
   * wheel's offset from its axle is where its centre must sit to touch the ground, or full droop in the air.
   */
  const holdUp = (frame: Frame): { normal: Vector3; touching: number } => {
    const normalSum = new Vector3();
    let touching = 0;
    bearing = false;
    wheels.forEach(({ axle, radius }, index) => {
      const point = axle.clone().applyQuaternion(frame.q).add(frame.position);
      const ground = springGround(frame, point, radius + ARCADE_TUNING.travelMetres);
      grounded[index] = ground !== undefined;
      pressings[index] = 0;
      if (!ground) {
        offsets[index] = -ARCADE_TUNING.travelMetres;
        return;
      }
      const rest = radius + ARCADE_TUNING.travelMetres / 2;
      // A leaning hull's own up pushes along the ground too, which would walk it away. Its springs push along the
      // ground's normal, and so they also read their length and speed along it, or they would put energy in.
      const push = level ? frame.up : ground.normal;
      const height = ground.lengthMetres * frame.up.dot(push);
      const rising = vectorOf(body.velocityAtPoint(point)).dot(push);
      const force = Math.max(0, stiffness[index]! * (rest - height) - damping[index]! * rising);
      body.addForceAtPoint(push.clone().multiplyScalar(force), point, false);
      const { x, y, z } = ground.normal;
      bearing ||= force > 0 && y > Math.sqrt(x * x + z * z);
      pressings[index] = force;
      offsets[index] = Math.max(-ARCADE_TUNING.travelMetres, radius - ground.lengthMetres);
      normalSum.add(ground.normal);
      touching += 1;
    });
    return { normal: normalSum.divideScalar(Math.max(1, touching)), touching };
  };

  /** Whether a drop lies within the distance this car needs to stop in, along `heading`, from `reach` ahead of the origin. */
  const dropWithin = (frame: Frame, heading: Vector3, reach: number, speedAlong: number): boolean => {
    const approach = Math.max(speedAlong, 0);
    const stopping = ((approach * approach) / (2 * ARCADE_TUNING.brakeDecel)) * ARCADE_TUNING.edgeStopMargin;
    const distance = Math.min(ARCADE_TUNING.maxLookaheadMetres, reach + ARCADE_TUNING.edgeMarginMetres + stopping);
    return edgeAhead(frame, heading, distance);
  };

  /**
   * The change in speed along the nose from the engine, as far as a drop ahead allows: the wheels' torques at the
   * speed the wheels roll at, held to what the tyres could grip. The engine's own braking is among them. The wheels
   * answer to the drive by rolling at the speed its pull and the `resisting` change from the tyres and the brakes leave
   * the body with; the air's drag has already been taken this step.
   */
  const driving = (input: DriveInput, along: number, edge: Edges, resisting: number): number => {
    const { demand, weights } = driveRequest(car, input, astern());
    const pushed = (torques: readonly number[]): number => {
      const pull = torques.reduce((sum, torque, index) => sum + torque / wheels[index]!.radius, 0) / massKg;
      // A pull against the way the car moves, the engine's braking, takes it away from any edge it is heading for.
      const blocked = pull * along >= 0 && (pull > 0 ? edge.forward : edge.behind);
      return (blocked ? 0 : clamp(pull, -ARCADE_TUNING.tractionAccel, ARCADE_TUNING.tractionAccel)) * STEP_SECONDS;
    };
    reading = context.powertrain?.step(demand, {
      speeds: speedsAt(along),
      weights,
      answer: (torques) => speedsAt(along + pushed(torques) + resisting),
    });
    return pushed(reading?.torques ?? []);
  };

  const slowing = (along: number, rate: number): number =>
    -sign(along) * Math.min(Math.abs(along), rate * STEP_SECONDS);

  /** The change in speed along the nose from the tyres and the brakes. */
  const braking = (input: DriveInput, along: number): number => {
    const brakes = ARCADE_TUNING.brakeDecel * Math.max(input.brake, input.handbrake ? 1 : 0);
    return slowing(along, resistance.rollingDecel + brakes);
  };

  /** The extra braking that stops a car short of a drop it is moving towards. */
  const edgeStop = (along: number, edge: Edges): number =>
    (along > 0 && edge.forward) || (along < 0 && edge.behind)
      ? slowing(along, ARCADE_TUNING.brakeDecel * ARCADE_TUNING.edgeBrakeFactor)
      : 0;

  /**
   * The roll and pitch rates: the slow lean that lays a build standing on its wheels onto the ground. One whose wheels
   * cannot hold it level keeps its body's own, so it falls and rests where its weight puts it.
   */
  const leaning = (frame: Frame, normal: Vector3): Vector3 => {
    if (!level) {
      const spin = vectorOf(body.angvel());
      return spin.addScaledVector(normal, -spin.dot(normal) / normal.lengthSq());
    }
    const aligned = frame.up.clone().cross(normal).multiplyScalar(ARCADE_TUNING.alignRate);
    return aligned.clampLength(0, ARCADE_TUNING.alignMaxRate);
  };

  /** How fast the car turns about the ground's normal, and its roll and pitch with it. */
  const turning = (input: DriveInput, frame: Frame, normal: Vector3, along: number): Vector3 => {
    const speed = Math.abs(along);
    const falloff = 1 - ARCADE_TUNING.yawFalloff * clamp(speed / ARCADE_TUNING.yawFalloffSpeed, 0, 1);
    const bicycleYaw = steers ? (along * tanOf(-input.steer * MAX_STEER_RADIANS)) / wheelbase : 0;
    const yawCurve = clamp(bicycleYaw * falloff * yawGain, -ARCADE_TUNING.yawMax, ARCADE_TUNING.yawMax);
    // Tracks run against each other turn the build whichever way it rolls, and where it stands, on the engine's drive.
    const trackTurn = context.powertrain?.stopped ? 0 : tracksAsBody(input, astern()).turn;
    const yaw = byTracks ? -trackTurn * ARCADE_TUNING.trackYawMax : yawCurve;
    return normal.clone().multiplyScalar(yaw).add(leaning(frame, normal));
  };

  const gripRateOf = (input: DriveInput, along: number): number =>
    input.handbrake
      ? ARCADE_TUNING.gripHandbrake
      : ARCADE_TUNING.gripSlow +
        (ARCADE_TUNING.gripFast - ARCADE_TUNING.gripSlow) * clamp(Math.abs(along) / ARCADE_TUNING.gripFastSpeed, 0, 1);

  /** The velocity after this step's driving, braking, grip and hold. */
  const slid = (velocity: Vector3, input: DriveInput, frame: Frame, edge: Edges): Vector3 => {
    const along = velocity.dot(frame.forward);
    const across = velocity.dot(frame.left);
    // Not `Math.hypot` or `Math.exp`, which engines round differently; square roots and divisions are exactly rounded in every engine.
    if (input.throttle === 0 && Math.sqrt(along * along + across * across) < ARCADE_TUNING.holdSpeed) {
      return velocity.clone().addScaledVector(frame.forward, -along).addScaledVector(frame.left, -across);
    }
    // The share of the slip lost in one step is 1 - exp(-x), here its [2/2] Pade approximant x / (1 + x/2 + x^2/12).
    const decay = gripRateOf(input, along) * STEP_SECONDS;
    const deltaAcross = -across * (decay / (1 + decay / 2 + (decay * decay) / 12));
    const resisting = braking(input, along) + edgeStop(along, edge);
    const deltaAlong = driving(input, along, edge, resisting) + resisting;
    return velocity.clone().addScaledVector(frame.forward, deltaAlong).addScaledVector(frame.left, deltaAcross);
  };

  const rollingSpeeds = (): number[] => speedsAt(vectorOf(body.linvel()).dot(frameOf(body).forward));

  return {
    step(input: DriveInput) {
      passCommands(context.powertrain, input, rollingSpeeds);
      if (!idle(input)) {
        body.wakeUp();
      }
      ({ steer } = input);
      // A sleeping body keeps the forces added to it, so a car held still is left alone until the driver asks again.
      if (body.isSleeping()) {
        return;
      }
      // A force at a point also adds a torque, which persists like the force; left in place, one uneven landing spins the car.
      body.resetForces(false);
      body.resetTorques(false);
      const frame = frameOf(body);
      const { normal, touching } = holdUp(frame);
      const velocity = vectorOf(body.linvel());
      const speed = velocity.length();
      if (speed > 0) {
        velocity.multiplyScalar(1 - Math.min(1, (resistance.dragDecel(speed) * STEP_SECONDS) / speed));
        body.setLinvel(velocity, false);
      }
      const along = velocity.dot(frame.forward);
      const lastReading = reading;
      if (touching >= groundedWheels) {
        const edge = {
          forward: dropWithin(frame, frame.forward, frontZ, along),
          behind: dropWithin(frame, frame.forward.clone().negate(), -rearZ, -along),
        };
        body.setLinvel(slid(velocity, input, frame, edge), false);
        body.setAngvel(turning(input, frame, normal, along), false);
      }
      // The starter turns on a car no drive reaches too: one held still, or with too few wheels on the ground.
      if (input.starter && reading === lastReading) {
        driving({ ...IDLE_INPUT, starter: true }, along, { forward: false, behind: false }, 0);
      }
      // A wheel rolls at the speed its own side of the body has, so the two sides of a build turning where it stands
      // roll against each other.
      const yawRate = vectorOf(body.angvel()).dot(frame.up);
      wheels.forEach((wheel, index) => {
        spins[index] = spins[index]! + ((along - yawRate * wheel.axle.x) / wheel.radius) * STEP_SECONDS;
      });
    },
    wheelSpeeds: rollingSpeeds,
    bearing: () => bearing,
    driveReading: () => readingNow(context.powertrain, reading),
    state(): ArcadeState {
      return {
        model: 'arcade',
        steer,
        wheels: wheels.map((_, index) => ({
          offset: offsets[index]!,
          grounded: grounded[index]!,
          pressing: pressings[index]!,
        })),
        reading: reading ?? null,
      };
    },
    restore(state) {
      const saved = stateOfModel(state, 'arcade');
      ({ steer } = saved);
      reading = saved.reading ?? undefined;
      saved.wheels.forEach((wheel, index) => {
        offsets[index] = wheel.offset;
        grounded[index] = wheel.grounded;
        pressings[index] = wheel.pressing;
      });
    },
    wheelPoses(): readonly WheelPose[] {
      return wheels.map(({ steered }, index) => ({
        steer: steered ? sinCosOf(-steer * MAX_STEER_RADIANS) : STRAIGHT_AHEAD,
        spinRadians: spins[index]!,
        suspensionMetres: offsets[index]!,
        inContact: grounded[index]!,
        loadNewtons: pressings[index]!,
      }));
    },
  };
};
