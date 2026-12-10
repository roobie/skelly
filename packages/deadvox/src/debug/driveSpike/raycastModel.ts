import {
  barDamping,
  beltHeld,
  beltRate,
  couplingsOf,
  type DriveReading,
  groundedTrackMates,
  hangWheels,
  restingLoadShares,
  tyreForce,
  tyreSlip,
  type WheelCoupling,
  type WheelGround,
  type WheelStepped,
  type WheelTorques,
  wheelStep,
} from '@skelly/engine/vehicles';
import { MathUtils, Quaternion, Vector3 } from 'three';
import type { WheelFitting } from './carModel.ts';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS } from './contactModel.ts';
import type { DriveInput, WheelPose } from './driveInput.ts';
import { drivelineOf } from './driveline.ts';
import { sinCosOf } from './exactTrig.ts';
import { GRAVITY, LEFT, UP } from './vehicleFrame.ts';
import { driveRequest, idleFor, passCommands, readingNow } from './wheelDrive.ts';

const { clamp } = MathUtils;

/**
 * The suspension's own choices; what a car weighs and where its weight sits come from the build.
 *
 * @internal Exported for tests, which hold the model to the deceleration it states.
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
  /** Floors for a wheel fitting that has no radius or width of its own, which a collision shape cannot take. */
  thinnestWheelMetres: 0.02,
  /** A wheel's mass is at least this, so a fitting with none does not spin up without limit under its torque. */
  lightestWheelKg: 1,
  brakeDecel: 10,
  /** The wheels' brake at rest, so an idle car on a slope is held by its brakes rather than left to roll. */
  parkingDecel: 6,
  handbrakeDecel: 8,
} as const;

/** Rapier's cylinders stand along y; the wheel's axle is the vehicle's x axis. */
const QUARTER_TURN_ABOUT_Z = new Quaternion(0, 0, Math.SQRT1_2, Math.SQRT1_2);
/** A wheel's own right-hand axis is -x, since the vehicle frame has its left on +x. */
const RIGHT = LEFT.clone().negate();
/** Ground whose normal leans further from the suspension axis than this is a wall, not support. */
const MIN_NORMAL_ALIGNMENT = 0.1;
/**
 * The share of the car's sideways slip that one step's side impulses may take out between all its wheels, so a tyre's
 * force never carries the car past the slide it would stop. Rapier's `resolve_single_unilateral` in
 * `ray_cast_vehicle_controller.rs` scales each wheel's by a `contact_damping` of 0.2, a fifth of the slip per wheel,
 * which four wheels sum to this; spread over every wheel instead, a car on more wheels neither grips harder nor
 * overshoots into a slide the other way.
 */
const SIDE_SLIP_SHARE = 0.8;

interface WheelContact {
  /** The wheel it belongs to, indexed like `CarModel.wheels`. */
  readonly index: number;
  /** On the wheel's mid-plane, where the tyre meets the ground. */
  readonly point: Vector3;
  readonly normal: Vector3;
  /** From the wheel's mount to its hub, so negative when the hub is pushed above its mount. */
  readonly length: number;
}

/**
 * What one tyre has to work with: how fast the car slides across it and the most sideways impulse that may stop that
 * slide, the force pressing it down, how many wheels share the ground and how far the pedal is down.
 */
interface TyreGrab {
  readonly across: number;
  readonly sideCap: number;
  readonly pressing: number;
  readonly grounded: number;
  readonly pedal: number;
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
 * how the car grips and turns. Wheels a solid axle, a bogie or an anti-roll bar couples hang and press as it lets them; see
 * `packages/engine/src/core/vehicleSuspension.ts`, `hangWheels`. Steering, drive and braking follow each wheel's
 * `steered` role and drive leg read from the build. A car with no throttle, brake or handbrake is held by a parking
 * brake, so it does not roll off a slope. Each wheel turns as the drive, its brakes and its tyre's force turn it, and
 * the tyre pushes the car by how far its surface slips on the ground, along and across, up to the grip its part states
 * (`packages/engine/src/core/vehicleTyres.ts`, `tyreForce`); every force acts at its contact, as a real tyre's does. The
 * spring and impulse bookkeeping follow Rapier's own ray-cast vehicle controller, which can only cast rays: its side
 * impulse from start-of-step velocities and its rolling stop shared among the wheels on the ground, which here bound
 * what a tyre's force may take out of the slip in one step. A ray under each hub finds the ground the wheel really
 * stands on where the cylinder's sweep cannot: past a wall beside the wheel, which is not ground, and through a seam
 * the sweep slipped into.
 */
export const createRaycastModel = ({ api, world, body, car, powertrain }: ContactContext): ContactModel => {
  const shares = restingLoadShares(car.wheels, car.centreOfMass);
  const driveline = drivelineOf(car);
  const coupled =
    car.drive &&
    couplingsOf(
      car.drive,
      car.wheels.map(({ leg }) => leg),
    );
  // The torque each wheel is driven with this step, which a wheel off the ground keeps: its differential gives it its
  // share whatever the others have to grip with.
  let reading: DriveReading | undefined;
  let torques: readonly number[] = [];
  const idle = idleFor(car);
  const sideDamping = SIDE_SLIP_SHARE / car.wheels.length;
  const trackSides = car.wheels.map(({ trackSide }) => trackSide);
  const radii = car.wheels.map(({ rollingRadiusMetres }) =>
    Math.max(rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres),
  );
  // A wheel is a solid disc of its own mass; the engine's and the shafts' own inertia are not modelled.
  const wheelInertias = car.wheels.map(
    ({ massKg }, index) => (Math.max(massKg, RAYCAST_TUNING.lightestWheelKg) * radii[index]! * radii[index]!) / 2,
  );
  const omega = 2 * Math.PI * RAYCAST_TUNING.suspensionHz;
  // A spring's length is its rest length less this sag under its share of the weight; the cast reaches no further than
  // the rest length, so a wheel can extend by the sag and no more before it leaves the ground.
  const sag = GRAVITY / (omega * omega);
  const rest = sag + RAYCAST_TUNING.parkedLengthMetres;
  const reach = RAYCAST_TUNING.castHeadroomMetres;
  // Spring and damper are per unit of the car's mass, as the controller defines them.
  const stiffness = shares.map((share) => omega * omega * share);
  // A wheel on a beam may hang below its spring's rest length, as far as the beam articulates, so it casts that far.
  const droop = car.wheels.map(() => 0);
  // A wheel's force is capped by the load it carries; a beam or an anti-roll bar may rest its whole pair's load on one
  // wheel, so its wheels are capped by the pair's.
  const capShares = [...shares];
  for (const { ends } of [...car.beams, ...car.bars]) {
    const pairShare = ends.reduce((sum, end) => sum + shares[end]!, 0);
    for (const end of ends) {
      capShares[end] = pairShare;
    }
  }
  for (const { ends, articulationMetres } of car.beams) {
    for (const end of ends) {
      droop[end] = articulationMetres;
    }
  }
  // A bar's stiffness hangs the wheels per unit of the car's mass, as the springs do; its damping acts in newtons.
  const coupling: WheelCoupling = {
    beams: car.beams,
    bars: car.bars.map((bar) => ({ ...bar, stiffness: bar.stiffness / car.massKg })),
  };
  const peakOf = (index: number): number => capShares[index]! * car.massKg * GRAVITY * RAYCAST_TUNING.peakForceFactor;
  const steerAngles = car.wheels.map(() => 0);
  const lengths = car.wheels.map(() => rest);
  /** How fast each wheel turns, in radians a second, positive along the nose. */
  const spinRates = car.wheels.map(() => 0);
  /** How far each wheel has turned, as it is drawn. */
  const spins = car.wheels.map(() => 0);
  const touching = car.wheels.map(() => false);
  const loads = car.wheels.map(() => 0);
  /** How far each tyre slipped on the last step, as `WheelPose.slip` states it; a wheel off the ground slips on nothing. */
  const slips = car.wheels.map(() => 0);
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
      local.x * local.x * inverseInertia[0]! +
      local.y * local.y * inverseInertia[1]! +
      local.z * local.z * inverseInertia[2]!;
    return 1 / (body.invMass() + rotational);
  };

  const speedAt = (point: Vector3, direction: Vector3): number =>
    new Vector3().copy(body.velocityAtPoint(point)).dot(direction);

  /** A turn of `angle` about the vehicle's up axis, from exactly rounded half-angle values. */
  const turnAboutUp = (angle: number): Quaternion => {
    const { sin, cos } = sinCosOf(angle / 2);
    return new Quaternion(0, sin, 0, cos);
  };

  /** The body's orientation turned by the wheel's steer, in which the wheel's axle is its own right-hand axis. */
  const steeredFrame = (frame: BodyFrame, index: number): Quaternion =>
    frame.q.clone().multiply(turnAboutUp(steerAngles[index]!));

  /** The tyre's mid-plane touching point for a hub at `hub`, wherever along its touching line the witness is. */
  const midPlane = (frame: BodyFrame, index: number, hub: Vector3, witness: Vector3): Vector3 => {
    const axis = RIGHT.clone().applyQuaternion(steeredFrame(frame, index));
    return witness.clone().addScaledVector(axis, -witness.clone().sub(hub).dot(axis));
  };

  /** The wheel's cylinder swept down from `start`, to the first thing it meets. */
  const sweepTyre = (frame: BodyFrame, index: number, start: Vector3) =>
    world.castShape(
      start,
      steeredFrame(frame, index).multiply(QUARTER_TURN_ABOUT_Z),
      frame.up.clone().negate(),
      shapes[index]!,
      0,
      reach + rest + droop[index]!,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );

  /**
   * The ground a sweep met. A hit at once, or on a face that leans away from the suspension axis, is a wall beside the
   * wheel, not ground to stand on, and its normal would push the car sideways.
   */
  const groundOf = (
    frame: BodyFrame,
    index: number,
    start: Vector3,
    hit: NonNullable<ReturnType<typeof sweepTyre>>,
  ): WheelContact | undefined => {
    const normal = new Vector3().copy(hit.normal1);
    if (hit.time_of_impact <= 0 || normal.dot(frame.up) < MIN_NORMAL_ALIGNMENT) {
      return undefined;
    }
    const hub = start.clone().addScaledVector(frame.up, -hit.time_of_impact);
    const point = midPlane(frame, index, hub, new Vector3().copy(hit.witness1));
    return { index, point, normal, length: hit.time_of_impact - reach };
  };

  /** A ray down the wheel's mid-plane from `start`: the ground under the hub, measured as the cylinder's sweep is. */
  const castUnderHub = (frame: BodyFrame, index: number, start: Vector3): WheelContact | undefined => {
    const radius = Math.max(car.wheels[index]!.rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres);
    const hit = world.castRayAndGetNormal(
      new api.Ray(start, frame.up.clone().negate()),
      reach + rest + droop[index]! + radius,
      true,
      undefined,
      undefined,
      undefined,
      body,
    );
    const normal = hit && new Vector3().copy(hit.normal);
    if (!(hit && normal && normal.dot(frame.up) >= MIN_NORMAL_ALIGNMENT)) {
      return undefined;
    }
    const point = start.clone().addScaledVector(frame.up, -hit.timeOfImpact);
    return { index, point, normal, length: hit.timeOfImpact - radius - reach };
  };

  /**
   * The ground a wheel meets first. The bottom of the tread's mid-plane is a point of the cylinder straight below the
   * hub, so the cylinder meets ground no later than the ray under the hub, less the wheel's radius. A sweep that finds
   * ground later, or none, has passed through ground the ray finds: on a voxel collider a cylinder rolled or yawed
   * across the grid can miss the top face at a seam between level blocks and meet a buried side face instead. The ray
   * is also the way past a wall the sweep met.
   */
  const cast = (frame: BodyFrame, index: number): WheelContact | undefined => {
    const { axle } = car.wheels[index]!;
    const mount = new Vector3(axle[0], axle[1] + RAYCAST_TUNING.parkedLengthMetres, axle[2])
      .applyQuaternion(frame.q)
      .add(frame.position);
    const start = mount.addScaledVector(frame.up, reach);
    const hit = sweepTyre(frame, index, start);
    const swept = hit && groundOf(frame, index, start, hit);
    const under = castUnderHub(frame, index, start);
    return swept && !(under && under.length < swept.length) ? swept : under;
  };

  /**
   * How much more of the wheel's spring than of the contact normal's push a push along the suspension axis takes, and
   * whether the contact is ground at all rather than a wall's face.
   */
  const slantOf = (frame: BodyFrame, { normal }: WheelContact) => {
    const alignment = normal.dot(frame.up);
    const flat = alignment >= MIN_NORMAL_ALIGNMENT;
    return { flat, slant: flat ? 1 / alignment : 1 / MIN_NORMAL_ALIGNMENT };
  };

  /** How fast the wheel's spring is extending, from the body's motion at the contact now; none on a wall's face. */
  const extendingAt = (frame: BodyFrame, contact: WheelContact): number => {
    const { flat, slant } = slantOf(frame, contact);
    return flat ? speedAt(contact.point, contact.normal) * slant : 0;
  };

  /**
   * The push of the wheel's spring and its anti-roll bar's stiffness, as `press` per unit of the car's mass, and of its
   * damper, which bounds its grip. The damper reads the body's motion before any spring has pushed, so the order the
   * wheels are listed in decides nothing.
   */
  const suspend = (frame: BodyFrame, contact: WheelContact, press: number): number => {
    const share = shares[contact.index]!;
    const damping = 2 * RAYCAST_TUNING.dampingRatio * omega * share;
    const perMass = press * slantOf(frame, contact).slant - damping * extendingAt(frame, contact);
    return clamp(perMass * car.massKg, 0, peakOf(contact.index));
  };

  /** Pushes the car off one wheel's ground along its normal by `force`, which pulls when negative. */
  const pushOff = (contact: WheelContact, force: number): void => {
    body.applyImpulseAtPoint(contact.normal.clone().multiplyScalar(force * world.timestep), contact.point, false);
  };

  /** One wheel through the step under `applied`, on `ground` or in the air. */
  const stepWheel = (index: number, ground: WheelGround | undefined, applied: WheelTorques): WheelStepped => {
    const wheel = { rate: spinRates[index]!, inertia: wheelInertias[index]!, radiusMetres: radii[index]! };
    return wheelStep(wheel, applied, world.timestep, ground);
  };

  /** Turns one wheel and draws it turned. */
  const spinWheel = (index: number, ground: WheelGround | undefined, applied: WheelTorques): WheelStepped => {
    const stepped = stepWheel(index, ground, applied);
    spinRates[index] = stepped.rate;
    spins[index] = spins[index]! + stepped.rate * world.timestep;
    return stepped;
  };

  /** The rate the belt of its track holds a wheel off the ground to; none for a wheel of no track or of one in the air. */
  const beltOf = (index: number, grounded: (index: number) => boolean): number | undefined =>
    beltRate(
      radii[index]!,
      groundedTrackMates(trackSides, index, grounded).map((mate) => spinRates[mate]! * radii[mate]!),
    );

  /**
   * A wheel off the ground has no tyre, so it spins up under its share of the drive, as an open differential lets it. A
   * wheel in a track is held to the belt, which the track's wheels on the ground run at one speed.
   */
  const spinFreeWheels = (input: DriveInput, grounded: (index: number) => boolean, pedal: number): void => {
    car.wheels.forEach((wheel, index) => {
      if (grounded(index)) {
        return;
      }
      const belt = beltOf(index, grounded);
      if (belt === undefined) {
        spinWheel(index, undefined, wheelTorques(input, wheel, index, pedal));
        return;
      }
      spinRates[index] = belt;
      spins[index] = spins[index]! + spinRates[index]! * world.timestep;
    });
  };

  /**
   * The torque the drive turns one wheel with, and the torque of its rolling resistance and brakes that holds it back, in
   * newton metres. A wheel the pedal drives is not braked; one the pedal is off, or nothing drives, is.
   */
  const wheelTorques = (input: DriveInput, wheel: WheelFitting, index: number, pedal: number) => {
    const braking = Math.max(
      input.brake * RAYCAST_TUNING.brakeDecel,
      input.handbrake && wheel.leg !== undefined ? RAYCAST_TUNING.handbrakeDecel : 0,
      idle(input) ? RAYCAST_TUNING.parkingDecel : 0,
    );
    const braked = pedal > 0 && wheel.leg !== undefined ? 0 : braking;
    // A deceleration is a force on the car's whole weight at this wheel's share, which the brake holds at the rim.
    const held = (driveline.rollingDecel + braked) * shares[index]! * car.massKg * radii[index]!;
    return { drive: torques[index] ?? 0, held };
  };

  /** A tyre's directions on the ground: along its axle, flattened onto the surface, and the way it rolls. */
  const tyreAxes = (frame: BodyFrame, { index, normal }: WheelContact) => {
    const axle = RIGHT.clone().applyQuaternion(steeredFrame(frame, index));
    axle.addScaledVector(normal, -axle.dot(normal)).normalize();
    return { axle, forward: normal.clone().cross(axle).normalize() };
  };

  /** How fast the car slides across a tyre at its contact, and the most sideways impulse that may stop that slide. */
  const slideOf = (frame: BodyFrame, contact: WheelContact) => {
    const { axle } = tyreAxes(frame, contact);
    const across = speedAt(contact.point, axle);
    return { across, sideCap: Math.abs(across) * effectiveMass(frame, contact.point, axle) * sideDamping };
  };

  /** What a wheel's tyre has under it: the car's speed and share of mass along it, and the tyre's push by its rim's speed. */
  const groundUnder = (
    frame: BodyFrame,
    contact: WheelContact,
    { across, pressing, grounded }: TyreGrab,
  ): WheelGround => {
    const { forward } = tyreAxes(frame, contact);
    const along = speedAt(contact.point, forward);
    const { tyre } = car.wheels[contact.index]!;
    return {
      along,
      carMassKg: effectiveMass(frame, contact.point, forward) / grounded,
      push: (rimSpeed) => tyreForce(tyre, pressing, { along, across, surface: rimSpeed }).along,
    };
  };

  /**
   * Turns one wheel by the drive and returns its push on the car along and across its contact by how the tyre slips
   * there, read from the body's motion before any tyre has pushed, so the order the wheels are listed in decides
   * nothing. The along push and the wheel's spin are stepped by `wheelStep`, which keeps the push within the slip it
   * would take out in the step, shared among the `grounded` wheels; the push across is held to the sideways slip alone.
   */
  const grip = (frame: BodyFrame, input: DriveInput, contact: WheelContact, load: TyreGrab) => {
    const { index, point } = contact;
    const wheel = car.wheels[index]!;
    const { axle, forward } = tyreAxes(frame, contact);
    const { across, sideCap, pressing, pedal } = load;
    const along = speedAt(point, forward);
    const ground = groundUnder(frame, contact, load);
    const applied = wheelTorques(input, wheel, index, pedal);
    const surface = (spinRates[index]! + (applied.drive * world.timestep) / wheelInertias[index]!) * radii[index]!;
    const sliding = clamp(
      tyreForce(wheel.tyre, pressing, { along, across, surface }).across * world.timestep,
      -sideCap,
      sideCap,
    );
    const { impulse } = spinWheel(index, ground, applied);
    return () => {
      body.applyImpulseAtPoint(forward.clone().multiplyScalar(impulse), point, false);
      body.applyImpulseAtPoint(axle.multiplyScalar(sliding), point, false);
    };
  };

  /**
   * How far a tyre is left slipping once every tyre has pushed, against the slide `across` it answered. Its rim and the
   * ground along it are read as the step leaves them. The rim its push is worked out from carries the whole step's
   * drive before the tyre has pushed back, which reads as a spin on every pull; and the ground from before the push
   * reads a rim the tyre brought to the ground's speed as slipping by the step's change of speed.
   */
  const slipLeft = (frame: BodyFrame, contact: WheelContact, across: number): number => {
    const { index, point } = contact;
    const along = speedAt(point, tyreAxes(frame, contact).forward);
    return tyreSlip(car.wheels[index]!.tyre, { along, across, surface: spinRates[index]! * radii[index]! });
  };

  /** The air's drag, at the centre of mass; it holds the car back in the air too. */
  const dragThrough = () => {
    const velocity = new Vector3().copy(body.linvel());
    const speed = velocity.length();
    if (speed > 0) {
      const slowed = driveline.dragDecel(speed) * car.massKg * world.timestep;
      body.applyImpulse(velocity.multiplyScalar(-slowed / speed), false);
    }
  };

  return {
    step(input: DriveInput) {
      passCommands(powertrain, input, () => spinRates);
      const frame = frameOf();
      // An impulse applied to a body that slept while parked does not wake it.
      if (!idle(input)) {
        body.wakeUp();
      }
      car.wheels.forEach((wheel, index) => {
        steerAngles[index] = wheel.steered ? -input.steer * MAX_STEER_RADIANS : 0;
      });
      // A sleeping body feels no gravity but keeps the springs' impulses, which would throw it up when it woke.
      if (body.isSleeping()) {
        return;
      }
      dragThrough();
      const casts = car.wheels.map((_, index) => cast(frame, index));
      const hung = hangWheels(
        coupling,
        casts.map((contact) => contact && rest - contact.length),
        stiffness,
      );
      const contacts = casts.flatMap((contact, index) => (contact && hung[index]!.touching ? [contact] : []));
      hung.forEach(({ compression }, index) => {
        lengths[index] = rest - compression;
      });
      touching.fill(false);
      loads.fill(0);
      slips.fill(0);
      // The bars damp the wheels' motion of the start of the step, before any wheel's spring has pushed.
      const compressing = car.wheels.map((): number | undefined => undefined);
      for (const contact of contacts) {
        compressing[contact.index] = -extendingAt(frame, contact);
      }
      const pressings = contacts.map((contact) => suspend(frame, contact, hung[contact.index]!.press));
      contacts.forEach((contact, at) => {
        pushOff(contact, pressings[at]!);
      });
      const forces = car.wheels.map(() => 0);
      contacts.forEach(({ index }, at) => {
        forces[index] = pressings[at]!;
      });
      const damped = barDamping(
        coupling.bars,
        car.wheels.map((_, index) => ({ compressing: compressing[index], force: forces[index]!, peak: peakOf(index) })),
      );
      contacts.forEach((contact, at) => {
        const gain = damped[contact.index]!;
        if (gain !== 0) {
          pushOff(contact, gain);
          pressings[at]! += gain;
        }
      });
      // Every wheel's lateral impulse is worked out against the velocities of the start of the step, then all are applied.
      const slides = contacts.map((contact) => slideOf(frame, contact));
      const { demand, weights } = driveRequest(car, input, powertrain?.astern ?? false);
      const isGrounded = (index: number) => contacts.some((contact) => contact.index === index);
      // A wheel the belt holds is on the ground as far as the gearbox is concerned: the belt is.
      const onBelt = (index: number) => beltHeld(trackSides, index, isGrounded);
      const grabs = contacts.map(
        (_, at): TyreGrab => ({
          ...slides[at]!,
          pressing: pressings[at]!,
          grounded: contacts.length,
          pedal: demand.throttle,
        }),
      );
      // Every wheel's answer is measured against the velocities of the start of the step, before any tyre has pushed.
      const grounds = car.wheels.map((): WheelGround | undefined => undefined);
      contacts.forEach((contact, at) => {
        grounds[contact.index] = groundUnder(frame, contact, grabs[at]!);
      });
      const turned = (index: number, drive: number): number => {
        const belt = grounds[index] ? undefined : beltOf(index, isGrounded);
        const { held } = wheelTorques(input, car.wheels[index]!, index, demand.throttle);
        return belt ?? stepWheel(index, grounds[index], { drive, held }).rate;
      };
      const dealt = (driven: readonly number[]) => (coupled ? coupled(driven, turned) : driven);
      reading = powertrain?.step(demand, {
        speeds: spinRates,
        weights,
        answer: (driven) => dealt(driven).map((drive, index) => turned(index, drive)),
        grounded: onBelt,
      });
      torques = reading ? dealt(reading.torques) : [];
      spinFreeWheels(input, isGrounded, demand.throttle);
      const pushes = contacts.map((contact, at) => {
        touching[contact.index] = true;
        loads[contact.index] = pressings[at]!;
        return grip(frame, input, contact, grabs[at]!);
      });
      for (const push of pushes) {
        push();
      }
      contacts.forEach((contact, at) => {
        slips[contact.index] = slipLeft(frame, contact, slides[at]!.across);
      });
    },
    driveReading: () => readingNow(powertrain, reading),
    wheelPoses(): readonly WheelPose[] {
      return car.wheels.map((_, index) => ({
        steerRadians: steerAngles[index]!,
        spinRadians: spins[index]!,
        suspensionMetres: RAYCAST_TUNING.parkedLengthMetres - lengths[index]!,
        inContact: touching[index]!,
        loadNewtons: loads[index]!,
        slip: slips[index]!,
      }));
    },
  };
};
