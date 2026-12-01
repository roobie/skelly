import { MathUtils, Quaternion, Vector3 } from 'three';
import type { WheelFitting } from './carModel.ts';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS } from './contactModel.ts';
import { type DriveInput, isIdle, type WheelPose } from './driveInput.ts';
import { FORWARD, GRAVITY, LEFT, staticLoadShares, UP } from './vehicleFrame.ts';

const { clamp } = MathUtils;

/**
 * The suspension's own choices; what a car weighs and where its weight sits come from the build.
 *
 * @internal Exported for tests, which hold the model to the deceleration and top speed it states.
 */
export const RAYCAST_TUNING = {
  suspensionHz: 2,
  /** 1 is critically damped. */
  dampingRatio: 0.7,
  /** The spring's length with the car parked: the hub hangs this far below its mount. */
  parkedLengthMetres: 0.15,
  /**
   * How far above its mount a wheel's cast starts, so ground that meets the wheel's front above the hub's reach (the
   * lip of a step) is found before the wheel is inside it, and the compressed spring lifts the car over it.
   */
  castHeadroomMetres: 0.5,
  /** The most a spring pushes, as a multiple of the weight it carries. */
  peakForceFactor: 4,
  frictionSlip: 8,
  /** How much of the height of a tyre's contact below the centre of mass its grip rolls the car about; 1 is all of it. */
  rollInfluence: 0.1,
  /** Floors for a wheel fitting that has no radius or width of its own, which a collision shape cannot take. */
  thinnestWheelMetres: 0.02,
  /** Drive force, as acceleration at full throttle for the whole car spread over its driven wheels. */
  engineAccel: 5,
  /** The engine stops pulling at this speed along the nose; drag is not modelled. */
  topSpeed: 10,
  reverseTopSpeed: 4,
  brakeDecel: 10,
  /** The wheels' brake at rest, so an idle car on a slope is held by its brakes rather than left to roll. */
  parkingDecel: 6,
  handbrakeDecel: 8,
} as const;

/** Rapier's cylinders stand along y; the wheel's axle is the vehicle's x axis. */
const QUARTER_TURN_ABOUT_Z = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
/** A wheel's own right-hand axis is -x, since the vehicle frame has its left on +x. */
const RIGHT = LEFT.clone().negate();
/** Ground whose normal leans further from the suspension axis than this is not pushed against along it. */
const MIN_NORMAL_ALIGNMENT = 0.1;

interface WheelContact {
  /** The wheel it belongs to, indexed like `CarModel.wheels`. */
  readonly index: number;
  /** On the wheel's mid-plane, where the tyre meets the ground. */
  readonly point: Vector3;
  readonly normal: Vector3;
  /** From the wheel's mount to its hub, so negative when the hub is pushed above its mount. */
  readonly length: number;
}

/** What one tyre has to work with: the sideways impulse that would stop its slide, and the force pressing it down. */
interface TyreGrab {
  readonly side: number;
  readonly pressing: number;
}

/** The body's pose for one step, read once. */
interface BodyFrame {
  readonly q: Quaternion;
  readonly position: Vector3;
  readonly centre: Vector3;
  readonly up: Vector3;
}

/**
 * The car as one dynamic body held up by a spring-damper per wheel. Each wheel casts its own cylinder down the suspension
 * axis, not a ray, so the ground ahead of and below the hub is found at the tyre's rim: the spring compresses as the
 * wheel meets the lip of a step, and the car rides up it. Each spring is sized to the load its wheel carries, so the
 * heavier end sits no lower and rings no slower, and tyre friction at the contact then lets the weight placement show in
 * how the car grips and turns. Steering, drive and braking follow each wheel's `steered` and `driven` roles read from
 * the build. A car with no throttle, brake or handbrake is held by a parking brake, so it does not roll off a slope.
 * The spring, friction circle and impulse bookkeeping follow Rapier's own ray-cast vehicle controller, which can only
 * cast rays.
 */
export const createRaycastModel = ({ api, world, body, car }: ContactContext): ContactModel => {
  const shares = staticLoadShares(
    car.wheels.map(({ axle }) => axle),
    car.centreOfMass,
  );
  const driven = car.wheels.filter(({ driven: isDriven }) => isDriven).length;
  const omega = 2 * Math.PI * RAYCAST_TUNING.suspensionHz;
  // A spring's length is its rest length less this sag under its share of the weight; the cast reaches no further than
  // the rest length, so a wheel can extend by the sag and no more before it leaves the ground.
  const sag = GRAVITY / omega ** 2;
  const rest = sag + RAYCAST_TUNING.parkedLengthMetres;
  const reach = RAYCAST_TUNING.castHeadroomMetres;
  const steerAngles = car.wheels.map(() => 0);
  const lengths = car.wheels.map(() => rest);
  const spins = car.wheels.map(() => 0);
  const inverseInertia = car.inertiaDiagonal.map((inertia) => 1 / inertia);
  const shapes = car.wheels.map(
    ({ widthMetres, rollingRadiusMetres }) =>
      new api.Cylinder(
        Math.max(widthMetres, RAYCAST_TUNING.thinnestWheelMetres) / 2,
        Math.max(rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres),
      ),
  );

  const frameOf = (): BodyFrame => {
    const { x, y, z, w } = body.rotation();
    const q = new Quaternion(x, y, z, w);
    return {
      q,
      position: new Vector3().copy(body.translation()),
      centre: new Vector3().copy(body.worldCom()),
      up: UP.clone().applyQuaternion(q),
    };
  };

  /** How much impulse along `direction` at `point` moves the body one unit of speed there. */
  const effectiveMass = (frame: BodyFrame, point: Vector3, direction: Vector3): number => {
    const arm = new Vector3().copy(point).sub(frame.centre).cross(direction);
    const local = arm.clone().applyQuaternion(frame.q.clone().invert());
    const rotational =
      local.x ** 2 * inverseInertia[0]! + local.y ** 2 * inverseInertia[1]! + local.z ** 2 * inverseInertia[2]!;
    return 1 / (body.invMass() + rotational);
  };

  /** Where a tyre's grip acts on the body: tyre forces at the ground would roll the car over, so they act nearer its height. */
  const leveredAt = (frame: BodyFrame, point: Vector3): Vector3 => {
    const below = point.clone().sub(frame.centre).dot(frame.up);
    return point.clone().addScaledVector(frame.up, -below * (1 - RAYCAST_TUNING.rollInfluence));
  };

  const speedAt = (point: Vector3, direction: Vector3): number =>
    new Vector3().copy(body.velocityAtPoint(point)).dot(direction);

  /** The body's orientation turned by the wheel's steer, in which the wheel's axle is its own right-hand axis. */
  const steeredFrame = (frame: BodyFrame, index: number): Quaternion =>
    frame.q.clone().multiply(new Quaternion().setFromAxisAngle(UP, steerAngles[index]!));

  const cast = (frame: BodyFrame, index: number): WheelContact | undefined => {
    const { axle } = car.wheels[index]!;
    const orientation = steeredFrame(frame, index).multiply(QUARTER_TURN_ABOUT_Z);
    const mount = new Vector3(axle[0], axle[1] + RAYCAST_TUNING.parkedLengthMetres, axle[2])
      .applyQuaternion(frame.q)
      .add(frame.position);
    const start = mount.clone().addScaledVector(frame.up, reach);
    const hit = world.castShape(
      start,
      orientation,
      frame.up.clone().negate(),
      shapes[index]!,
      0,
      reach + rest,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );
    if (!hit) {
      return undefined;
    }
    // The witness is anywhere along the line the tyre touches; the tyre's mid-plane is where its grip acts.
    const axis = RIGHT.clone().applyQuaternion(steeredFrame(frame, index));
    const hub = start.clone().addScaledVector(frame.up, -hit.time_of_impact);
    const witness = new Vector3().copy(hit.witness1);
    const point = witness.addScaledVector(axis, -witness.clone().sub(hub).dot(axis));
    return { index, point, normal: new Vector3().copy(hit.normal1), length: hit.time_of_impact - reach };
  };

  /** Pushes the car up off the ground by the wheel's spring and damper, and returns the force, which bounds its grip. */
  const suspend = (frame: BodyFrame, contact: WheelContact): number => {
    const share = shares[contact.index]!;
    const alignment = contact.normal.dot(frame.up);
    const flat = alignment >= MIN_NORMAL_ALIGNMENT;
    const slant = flat ? 1 / alignment : 1 / MIN_NORMAL_ALIGNMENT;
    const closing = flat ? speedAt(contact.point, contact.normal) * slant : 0;
    const damping = 2 * RAYCAST_TUNING.dampingRatio * omega * share;
    // Spring and damper are per unit of the car's mass, as the controller defines them.
    const perMass = omega ** 2 * share * (rest - contact.length) * slant - damping * closing;
    const force = clamp(perMass * car.massKg, 0, share * car.massKg * GRAVITY * RAYCAST_TUNING.peakForceFactor);
    body.applyImpulseAtPoint(contact.normal.clone().multiplyScalar(force * world.timestep), contact.point, false);
    return force;
  };

  /** One wheel's engine thrust and brake, each as the most impulse it may apply in one step. */
  const driveImpulses = (input: DriveInput, wheel: WheelFitting, load: number) => {
    const direction = input.reverse ? -1 : 1;
    const top = direction > 0 ? RAYCAST_TUNING.topSpeed : RAYCAST_TUNING.reverseTopSpeed;
    const nose = FORWARD.clone().applyQuaternion(new Quaternion().copy(body.rotation()));
    const pulling = direction * new Vector3().copy(body.linvel()).dot(nose) < top;
    const thrust =
      wheel.driven && pulling
        ? (input.throttle * direction * RAYCAST_TUNING.engineAccel * car.massKg) / Math.max(1, driven)
        : 0;
    const decel = Math.max(
      input.brake * RAYCAST_TUNING.brakeDecel,
      input.handbrake && wheel.driven ? RAYCAST_TUNING.handbrakeDecel : 0,
      isIdle(input) ? RAYCAST_TUNING.parkingDecel : 0,
    );
    // A wheel's brake is the most impulse it may apply in one step, so a deceleration is its force times the step.
    return { thrust: thrust * world.timestep, brake: decel * load * world.timestep };
  };

  /** A tyre's directions on the ground: along its axle, flattened onto the surface, and the way it rolls. */
  const tyreAxes = (frame: BodyFrame, { index, normal }: WheelContact) => {
    const axle = RIGHT.clone().applyQuaternion(steeredFrame(frame, index));
    axle.addScaledVector(normal, -axle.dot(normal)).normalize();
    return { axle, forward: normal.clone().cross(axle).normalize() };
  };

  /** The impulse that would stop a tyre sliding sideways at its contact. */
  const sideImpulse = (frame: BodyFrame, contact: WheelContact): number => {
    const { axle } = tyreAxes(frame, contact);
    return -speedAt(contact.point, axle) * effectiveMass(frame, contact.point, axle);
  };

  /** Pushes the car along and across one tyre's contact, as far as the force pressing the tyre down lets it grip. */
  const grip = (frame: BodyFrame, input: DriveInput, contact: WheelContact, load: TyreGrab) => {
    const { index, point } = contact;
    const wheel = car.wheels[index]!;
    const { axle, forward } = tyreAxes(frame, contact);
    const { thrust, brake } = driveImpulses(input, wheel, shares[index]! * car.massKg);
    const { side, pressing } = load;
    const rolling =
      thrust === 0 ? clamp(-speedAt(point, forward) * effectiveMass(frame, point, forward), -brake, brake) : thrust;
    // Grip is a circle: the push along and across the tyre together cannot exceed what the spring presses it on with.
    const grab = RAYCAST_TUNING.frictionSlip * pressing * world.timestep;
    const demand = Math.hypot(rolling, side);
    const scale = demand > grab ? grab / demand : 1;
    const impulse = forward
      .clone()
      .multiplyScalar(rolling * scale)
      .addScaledVector(axle, side * scale);
    body.applyImpulseAtPoint(impulse, leveredAt(frame, point), false);
    const radius = Math.max(wheel.rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres);
    spins[index] = spins[index]! + (speedAt(point, forward) / radius) * world.timestep;
  };

  return {
    step(input: DriveInput) {
      const frame = frameOf();
      // An impulse applied to a body that slept while parked does not wake it.
      if (!isIdle(input)) {
        body.wakeUp();
      }
      car.wheels.forEach((wheel, index) => {
        steerAngles[index] = wheel.steered ? -input.steer * MAX_STEER_RADIANS : 0;
      });
      const contacts = car.wheels.flatMap((_, index) => cast(frame, index) ?? []);
      lengths.fill(rest);
      const pressings = contacts.map((contact) => suspend(frame, contact));
      // Every wheel's lateral impulse is worked out against the velocities of the start of the step, then all are applied.
      const sides = contacts.map((contact) => sideImpulse(frame, contact));
      contacts.forEach((contact, at) => {
        lengths[contact.index] = contact.length;
        grip(frame, input, contact, { side: sides[at]!, pressing: pressings[at]! });
      });
    },
    wheelPoses(): readonly WheelPose[] {
      return car.wheels.map((_, index) => ({
        steerRadians: steerAngles[index]!,
        spinRadians: spins[index]!,
        suspensionMetres: RAYCAST_TUNING.parkedLengthMetres - lengths[index]!,
      }));
    },
    dispose() {
      // The body and the shapes are the world's and the model's own; nothing was added to the world.
    },
  };
};
