import {
  add,
  clamp,
  cross,
  dot,
  inverseRotation,
  lengthOf,
  multiplyRotation,
  normalize,
  type Quaternion,
  rotateVector,
  scale,
  sinCosOf,
  sub,
} from '@skelly/engine/math';
import {
  type BandForces,
  type BandSpin,
  bandStep,
  barDamping,
  beltHeld,
  brakeTorque,
  creepPush,
  creepRecovery,
  type DriveInput,
  type DriveReading,
  driveRequest,
  hangWheels,
  heldRate,
  NO_CREEP,
  readingNow,
  resistanceOf,
  restingLoadShares,
  selectableCouplingsOf,
  steeringOf,
  type TyreCreep,
  type TyreMotion,
  tyreCreep,
  tyreForce,
  tyreSlip,
  type WheelCoupling,
  type WheelGround,
  type WheelHeading,
  type WheelPose,
  type WheelSpin,
  type WheelStepped,
  type WheelTorques,
  wheelStep,
} from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { SUSPENSION_GROUPS } from './collisionGroups.ts';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS, stateOfModel } from './contactModel.ts';
import { LEFT, UP } from './frameAxes.ts';

/**
 * The suspension's own choices; what a car weighs, where its weight sits and how hard it brakes come from the build.
 *
 * @internal Exported for tests.
 */
export const RAYCAST_TUNING = {
  /** The spring of a wheel whose parts state none. */
  suspensionHz: 2,
  /** 1 is critically damped; every spring is damped to it, so a soft one has a soft damper. */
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
} as const;

/** Rapier's cylinders stand along y; the wheel's axle is the vehicle's x axis. */
const QUARTER_TURN_ABOUT_Z: Quaternion = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
/** A wheel's own right-hand axis is -x, since the vehicle frame has its left on +x. */
const RIGHT = scale(LEFT, -1);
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

/** The solver's vectors and rotations as the engine's maths takes them, and back. */
const tupleOf = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z];
const vectorOf = ([x, y, z]: Readonly<Vec3>) => ({ x, y, z });
const rotationOf = ([x, y, z, w]: Quaternion) => ({ x, y, z, w });

interface WheelContact {
  /** The wheel it belongs to, indexed like `CarModel.wheels`. */
  readonly index: number;
  /** On the wheel's mid-plane, where the tyre meets the ground. */
  readonly point: Vec3;
  readonly normal: Vec3;
  /** From the wheel's mount to its hub, so negative when the hub is pushed above its mount. */
  readonly length: number;
}

/** One point of the body and where in the world it was. */
interface Footing {
  readonly onBody: Vec3;
  readonly inWorld: Vec3;
}

type Point = readonly [number, number, number];

/** One wheel between steps. */
interface RaycastWheelState {
  /** Radians a second. */
  readonly spinRate: number;
  readonly creep: TyreCreep;
  readonly footing: { readonly onBody: Point; readonly inWorld: Point } | null;
  readonly suspensionLength: number;
  readonly load: number;
  readonly slip: number;
  readonly inContact: boolean;
}

/** The raycast model between steps. How far each wheel has turned is only drawn, so it is not kept. */
export interface RaycastState {
  readonly model: 'raycast';
  /** What the last step that steered was asked. */
  readonly steer: number;
  readonly wheels: readonly RaycastWheelState[];
  readonly reading: DriveReading | null;
}

/** What a band's step left one of its wheels on the ground: its tyre's push, and the band's speed it pushed from. */
interface BandPush {
  readonly index: number;
  readonly free: number;
  readonly impulse: number;
}

/**
 * What one tyre has to work with: the slide across it that it answers and the most sideways impulse that may stop
 * that, the speed along it that wins back a standing tyre's creep and the push its strained tread adds along it, the
 * force pressing it down, how many wheels share the ground, and for a wheel on the ground of a band what its band left
 * it to push.
 */
interface TyreGrab {
  readonly across: number;
  readonly sideCap: number;
  readonly winBack: number;
  readonly treadPush: number;
  readonly pressing: number;
  readonly grounded: number;
  readonly band?: BandPush | undefined;
}

/** The body's pose for one step, read once. */
interface BodyFrame {
  readonly q: Quaternion;
  readonly position: Vec3;
  readonly centre: Vec3;
  readonly up: Vec3;
}

/**
 * The car as one dynamic body held up by a spring-damper per wheel. Each wheel casts its own cylinder down the suspension
 * axis, not a ray, so the ground ahead of and below the hub is found at the tyre's rim: the spring compresses as the
 * wheel meets the lip of a step, and the car rides up it. Each spring is sized to the load its wheel carries, so the
 * heavier end sits no lower and rings no slower, and tyre friction at the contact then lets the weight placement show in
 * how the car grips and turns. Wheels a solid axle, a bogie or an anti-roll bar couples hang and press as it lets them; see
 * `packages/engine/src/core/vehicleSuspension.ts`, `hangWheels`. Steering, drive and braking follow each wheel's
 * `steered` role, drive leg and brakes read from the build. Nothing brakes a car whose driver lifts off every pedal:
 * it coasts against its engine, its tyres and the air, and only the handbrake holds it on a slope, since a brake that
 * came on by itself would stop a rolling car as hard as a deliberate one. Each wheel turns as the drive, its brakes and
 * its tyre's force turn it, and the tyre pushes the car by how far its surface slips on the ground, along and across,
 * up to the grip its part states (`packages/engine/src/core/vehicleTyres.ts`, `tyreForce`); a tyre that stands also
 * pulls back what it has crept, so a held car stays where it was left (`tyreCreep`). Every force acts at its contact,
 * as a real tyre's does. The
 * spring and impulse bookkeeping follow Rapier's own ray-cast vehicle controller, which can only cast rays: its side
 * impulse from start-of-step velocities and its rolling stop shared among the wheels on the ground, which here bound
 * what a tyre's force may take out of the slip in one step. A ray under each hub finds the ground the wheel really
 * stands on where the cylinder's sweep cannot: past a wall beside the wheel, which is not ground, and through a seam
 * the sweep slipped into.
 */
export const createRaycastModel = (context: ContactContext): ContactModel => {
  const { api, world, body, car, gravity } = context;
  const shares = restingLoadShares(car.wheels, car.centreOfMass);
  const resistance = resistanceOf(car, gravity);
  const couplingWith =
    car.drive &&
    selectableCouplingsOf(
      car.drive,
      car.wheels.map(({ leg }) => leg),
    );
  // The torque each wheel is driven with this step, which a wheel off the ground keeps: its differential gives it its
  // share whatever the others have to grip with.
  let reading: DriveReading | undefined;
  let torques: readonly number[] = [];
  const sideDamping = SIDE_SLIP_SHARE / car.wheels.length;
  const trackSides = car.wheels.map(({ trackSide }) => trackSide);
  /** The wheels each track's band runs under, which turn as one, on the ground or in the air. */
  const bands = [...new Set(trackSides.flatMap((side) => (side === undefined ? [] : [side])))].map((side) =>
    trackSides.flatMap((own, index) => (own === side ? [index] : [])),
  );
  const bandOfWheel = car.wheels.map((_, index) => bands.find((members) => members.includes(index)));
  const radii = car.wheels.map(({ rollingRadiusMetres }) =>
    Math.max(rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres),
  );
  // A wheel is a solid disc of its own mass; the engine's and the shafts' own inertia are not modelled.
  const wheelInertias = car.wheels.map(
    ({ massKg }, index) => (Math.max(massKg, RAYCAST_TUNING.lightestWheelKg) * radii[index]! * radii[index]!) / 2,
  );
  const omegas = car.wheels.map(
    ({ springCyclesPerSimSecond }) => 2 * Math.PI * (springCyclesPerSimSecond ?? RAYCAST_TUNING.suspensionHz),
  );
  // A spring's length is its rest length less its sag under its share of the weight; the cast reaches no further than
  // the rest length, so a wheel can extend by the sag and no more before it leaves the ground. A soft spring sags
  // further, so its wheel follows deeper ground.
  const rests = omegas.map((omega) => gravity / (omega * omega) + RAYCAST_TUNING.parkedLengthMetres);
  const reach = RAYCAST_TUNING.castHeadroomMetres;
  // Spring and damper are per unit of the car's mass, as the controller defines them.
  const stiffness = shares.map((share, index) => omegas[index]! * omegas[index]! * share);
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
  const peakOf = (index: number): number => capShares[index]! * car.massKg * gravity * RAYCAST_TUNING.peakForceFactor;
  const steering = steeringOf(car.wheels);
  /** A turn about the vehicle's up axis to `heading`, from its half angle's exactly rounded values. */
  const turnTo = ({ sin, cos }: WheelHeading): Quaternion => {
    const halfCos = Math.sqrt((1 + cos) / 2);
    return [0, sin / (2 * halfCos), 0, halfCos];
  };
  /** What the last step that steered was asked, and each wheel's heading under it, as drawn and as a turn about up. */
  let steer = 0;
  let headings: readonly WheelHeading[] = [];
  let steers: Quaternion[] = [];
  /** How far each standing tyre has crept; a wheel off the ground has none. */
  let creeps: readonly TyreCreep[] = car.wheels.map(() => NO_CREEP);
  /** Where each wheel's contact was on the last step, on the body and in the world; none for a wheel off the ground. */
  let footings: readonly (Footing | undefined)[] = car.wheels.map(() => undefined);
  const lengths = [...rests];
  /** How fast each wheel turns, in radians a second, positive along the nose. */
  const spinRates = car.wheels.map(() => 0);
  /** How far each wheel has turned, as it is drawn. */
  const spins = car.wheels.map((_, index) => context.drawnSpins?.[index] ?? 0);
  /** Whether the last step's wheels held the car up. */
  let bearing = false;
  const touching = car.wheels.map(() => false);
  const loads = car.wheels.map(() => 0);
  /** What the ground presses each wheel with on the step under way, in newtons; `loads` holds it once it has pushed. */
  const pressedOn = car.wheels.map(() => 0);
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
    const q: Quaternion = [x, y, z, w];
    return { q, position: tupleOf(body.translation()), centre: tupleOf(body.worldCom()), up: rotateVector(q, UP) };
  };

  /** How much impulse along `direction` at `point` moves the body one unit of speed there. */
  const effectiveMass = (frame: BodyFrame, point: Vec3, direction: Vec3): number => {
    const local = rotateVector(inverseRotation(frame.q), cross(sub(point, frame.centre), direction));
    const rotational =
      local[0] * local[0] * inverseInertia[0]! +
      local[1] * local[1] * inverseInertia[1]! +
      local[2] * local[2] * inverseInertia[2]!;
    return 1 / (body.invMass() + rotational);
  };

  const speedAt = (point: Vec3, direction: Vec3): number =>
    dot(tupleOf(body.velocityAtPoint(vectorOf(point))), direction);

  /**
   * Turns the steered wheels to what the driver asks, each to its own angle about the build's turn centre
   * (`packages/engine/src/core/vehicleSteering.ts`, `steeringOf`).
   */
  const steerTo = (to: number): void => {
    steer = to;
    const asked = sinCosOf(-to * MAX_STEER_RADIANS);
    headings = steering(asked.sin / asked.cos);
    steers = headings.map(turnTo);
  };
  steerTo(0);

  /** The body's orientation turned by the wheel's steer, in which the wheel's axle is its own right-hand axis. */
  const steeredFrame = (frame: BodyFrame, index: number): Quaternion => multiplyRotation(frame.q, steers[index]!);

  /** The tyre's mid-plane touching point for a hub at `hub`, wherever along its touching line the witness is. */
  const midPlane = (frame: BodyFrame, index: number, hub: Vec3, witness: Vec3): Vec3 => {
    const axis = rotateVector(steeredFrame(frame, index), RIGHT);
    return sub(witness, scale(axis, dot(sub(witness, hub), axis)));
  };

  /** The wheel's cylinder swept down from `start`, to the first thing it meets. */
  const sweepTyre = (frame: BodyFrame, index: number, start: Vec3) =>
    world.castShape(
      vectorOf(start),
      rotationOf(multiplyRotation(steeredFrame(frame, index), QUARTER_TURN_ABOUT_Z)),
      vectorOf(scale(frame.up, -1)),
      shapes[index]!,
      0,
      reach + rests[index]! + droop[index]!,
      true,
      undefined,
      SUSPENSION_GROUPS,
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
    start: Vec3,
    hit: NonNullable<ReturnType<typeof sweepTyre>>,
  ): WheelContact | undefined => {
    const normal = tupleOf(hit.normal1);
    if (hit.time_of_impact <= 0 || dot(normal, frame.up) < MIN_NORMAL_ALIGNMENT) {
      return undefined;
    }
    const hub = sub(start, scale(frame.up, hit.time_of_impact));
    const point = midPlane(frame, index, hub, tupleOf(hit.witness1));
    return { index, point, normal, length: hit.time_of_impact - reach };
  };

  /** A ray down the wheel's mid-plane from `start`: the ground under the hub, measured as the cylinder's sweep is. */
  const castUnderHub = (frame: BodyFrame, index: number, start: Vec3): WheelContact | undefined => {
    const radius = Math.max(car.wheels[index]!.rollingRadiusMetres, RAYCAST_TUNING.thinnestWheelMetres);
    const hit = world.castRayAndGetNormal(
      new api.Ray(vectorOf(start), vectorOf(scale(frame.up, -1))),
      reach + rests[index]! + droop[index]! + radius,
      true,
      undefined,
      SUSPENSION_GROUPS,
      undefined,
      body,
    );
    const normal = hit && tupleOf(hit.normal);
    if (!(hit && normal && dot(normal, frame.up) >= MIN_NORMAL_ALIGNMENT)) {
      return undefined;
    }
    const point = sub(start, scale(frame.up, hit.timeOfImpact));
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
    const mount = add(
      rotateVector(frame.q, [axle[0], axle[1] + RAYCAST_TUNING.parkedLengthMetres, axle[2]]),
      frame.position,
    );
    const start = add(mount, scale(frame.up, reach));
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
    const alignment = dot(normal, frame.up);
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
    const damping = 2 * RAYCAST_TUNING.dampingRatio * omegas[contact.index]! * share;
    const perMass = press * slantOf(frame, contact).slant - damping * extendingAt(frame, contact);
    return clamp(perMass * car.massKg, 0, peakOf(contact.index));
  };

  /** Pushes the car off one wheel's ground along its normal by `force`, which pulls when negative. */
  const pushOff = (contact: WheelContact, force: number): void => {
    const impulse = scale(contact.normal, force * world.timestep);
    body.applyImpulseAtPoint(vectorOf(impulse), vectorOf(contact.point), false);
  };

  const wheelOf = (index: number): WheelSpin => ({
    rate: spinRates[index]!,
    inertia: wheelInertias[index]!,
    radiusMetres: radii[index]!,
  });

  /** One wheel through the step under `applied`, on `ground` or in the air. */
  const stepWheel = (index: number, ground: WheelGround | undefined, applied: WheelTorques): WheelStepped =>
    wheelStep(wheelOf(index), applied, world.timestep, ground);

  /** Turns one wheel and draws it turned. */
  const spinWheel = (index: number, ground: WheelGround | undefined, applied: WheelTorques): WheelStepped => {
    const stepped = stepWheel(index, ground, applied);
    spinRates[index] = stepped.rate;
    spins[index] = spins[index]! + stepped.rate * world.timestep;
    return stepped;
  };

  /**
   * A wheel off the ground has no tyre, so it spins up under its share of the drive, as an open differential lets it. A
   * wheel in a track turns with its band instead, on the ground or off it.
   */
  const spinFreeWheels = (input: DriveInput, grounded: (index: number) => boolean): void => {
    car.wheels.forEach((_, index) => {
      if (!grounded(index) && bandOfWheel[index] === undefined) {
        spinWheel(index, undefined, wheelTorques(input, index));
      }
    });
  };

  /** A band's wheels as one: the speed of their surface, from the momentum they carry over the inertia they have there. */
  const bandSpin = (members: readonly number[]): BandSpin => {
    let [momentum, massKg] = [0, 0];
    for (const index of members) {
      const radius = radii[index]!;
      momentum += (wheelInertias[index]! * spinRates[index]!) / radius;
      massKg += wheelInertias[index]! / (radius * radius);
    }
    return { speed: momentum / massKg, massKg };
  };

  /** What turns a band and holds it back: each of its wheels' torques, `driveOf` giving the drive, over its radius. */
  const bandForces = (
    input: DriveInput,
    members: readonly number[],
    driveOf: (index: number) => number,
  ): BandForces => {
    let [drive, holding] = [0, 0];
    for (const index of members) {
      const applied = wheelTorques(input, index, driveOf(index));
      drive += applied.drive / radii[index]!;
      holding += applied.held / radii[index]!;
    }
    return { drive, held: holding };
  };

  /**
   * One band through the step, on the ground under those of its wheels `grounds` has one for, or in the air: the speed
   * its surface ends at, the speed every tyre's push was worked out from, and each wheel on the ground's push
   * (`packages/engine/src/core/vehicleWheel.ts`, `bandStep`). A sprocket drives and brakes the band, not a wheel, so the
   * band takes its wheels' torques together and passes them to the ground through every contact at one speed, each as
   * far as its own grip lets it.
   */
  const stepBand = (
    input: DriveInput,
    members: readonly number[],
    grounds: readonly (WheelGround | undefined)[],
    driveOf: (index: number) => number,
  ) => {
    const band = bandSpin(members);
    const applied = bandForces(input, members, driveOf);
    const down = members.filter((index) => grounds[index] !== undefined);
    const { impulses, speed, free } = bandStep(
      band,
      applied,
      world.timestep,
      down.map((index) => grounds[index]!),
    );
    return { speed, pushes: down.map((index, at): BandPush => ({ index, free, impulse: impulses[at]! })) };
  };

  /**
   * Steps every band, on the ground or in the air, and turns its wheels with it, drawn turned: what each of their wheels
   * on the ground pushes, by wheel.
   */
  const turnBands = (input: DriveInput, grounds: readonly (WheelGround | undefined)[]): Map<number, BandPush> => {
    const pushed = new Map<number, BandPush>();
    for (const members of bands) {
      const { speed, pushes } = stepBand(input, members, grounds, (index) => torques[index] ?? 0);
      for (const index of members) {
        spinRates[index] = speed / radii[index]!;
        spins[index] = spins[index]! + spinRates[index]! * world.timestep;
      }
      for (const push of pushes) {
        pushed.set(push.index, push);
      }
    }
    return pushed;
  };

  /**
   * The rate a wheel would turn at this step under `drive`, as a coupling or the redline asks it, turning nothing. A
   * wheel of a band answers for its band: a band's wheels share one leg, which the drive turns alike.
   */
  const answerUnder =
    (input: DriveInput, grounds: readonly (WheelGround | undefined)[]) =>
    (index: number, drive: number): number => {
      const band = bandOfWheel[index];
      return band
        ? stepBand(input, band, grounds, () => drive).speed / radii[index]!
        : stepWheel(index, grounds[index], wheelTorques(input, index, drive)).rate;
    };

  /**
   * The torque `drive` turns one wheel with, and the torque of its rolling resistance and brakes that holds it back, in
   * newton metres. The brakes hold what their parts state, whatever the build weighs
   * (`packages/engine/src/core/vehicleBrakes.ts`, `brakesOf`).
   */
  const wheelTorques = (input: DriveInput, index: number, drive = torques[index] ?? 0): WheelTorques => {
    // Rolling resistance is a deceleration: a force on the car's whole weight at this wheel's share, held at the rim.
    let rolling = resistance.rollingDecel * shares[index]! * car.massKg * radii[index]!;
    // Worn running gear holds its own wheel back as hard as the ground loads it, so the car pulls towards a bad corner.
    const { drag } = car.wheels[index]!;
    if (drag !== undefined) {
      rolling += drag * pressedOn[index]! * radii[index]!;
    }
    return { drive, held: rolling + brakeTorque(car.brakes[index]!, input.brake, input.handbrake) };
  };

  /** A tyre's directions on the ground: along its axle, flattened onto the surface, and the way it rolls. */
  const tyreAxes = (frame: BodyFrame, { index, normal }: WheelContact) => {
    const across = rotateVector(steeredFrame(frame, index), RIGHT);
    const axle = normalize(sub(across, scale(normal, dot(across, normal))));
    return { axle, forward: normalize(cross(normal, axle)) };
  };

  /** How a tyre and the ground under its contact move, as the body and the wheel move now. */
  const motionAt = (frame: BodyFrame, contact: WheelContact): TyreMotion => {
    const { index, point } = contact;
    const { axle, forward } = tyreAxes(frame, contact);
    return { along: speedAt(point, forward), across: speedAt(point, axle), surface: spinRates[index]! * radii[index]! };
  };

  /**
   * How a tyre's contact has moved over the ground through the last step, from where the body has carried it since. The
   * body's speed now is not how it moved: the solver adds gravity in parts through a step, so a body that ends each
   * step falling has not fallen that far, and a creep gathered from its speed would walk a parked car uphill.
   */
  const movedSince = (frame: BodyFrame, contact: WheelContact, { onBody, inWorld }: Footing): TyreMotion => {
    const { axle, forward } = tyreAxes(frame, contact);
    const moved = sub(add(rotateVector(frame.q, onBody), frame.position), inWorld);
    return {
      along: dot(moved, forward) / world.timestep,
      across: dot(moved, axle) / world.timestep,
      surface: spinRates[contact.index]! * radii[contact.index]!,
    };
  };

  /** Each standing tyre's creep after the last step, and the footing the next step measures from. */
  const creepOver = (frame: BodyFrame, contacts: readonly WheelContact[]): void => {
    const crept = car.wheels.map(() => NO_CREEP);
    const stood = car.wheels.map((): Footing | undefined => undefined);
    const toBody = inverseRotation(frame.q);
    for (const contact of contacts) {
      const { index, point } = contact;
      const footing = footings[index];
      if (footing) {
        const moved = movedSince(frame, contact, footing);
        crept[index] = tyreCreep(car.wheels[index]!.tyre, creeps[index]!, moved, world.timestep);
      }
      stood[index] = { onBody: rotateVector(toBody, sub(point, frame.position)), inWorld: point };
    }
    creeps = crept;
    footings = stood;
  };

  /**
   * The slide across a tyre that it answers, the ground's own and what wins back its creep, with the most sideways
   * impulse that may stop the ground's slide and let the strained tread push on top; and the speed along the tyre that
   * wins back its creep that way, with what its tread pushes along.
   */
  const slideOf = (frame: BodyFrame, contact: WheelContact, motion: TyreMotion, pressing: number) => {
    const { axle } = tyreAxes(frame, contact);
    const { tyre } = car.wheels[contact.index]!;
    const creep = creeps[contact.index]!;
    const recovery = creepRecovery(tyre, creep);
    const tread = creepPush(tyre, pressing, creep);
    const sideMass = effectiveMass(frame, contact.point, axle) * sideDamping;
    return {
      across: motion.across + recovery.across,
      sideCap: Math.abs(motion.across * sideMass - tread.across * world.timestep),
      winBack: recovery.along,
      treadPush: tread.along,
    };
  };

  /** The speed along a tyre that it answers: the ground's own and what wins back its creep. */
  const answeredAlong = (frame: BodyFrame, contact: WheelContact, { winBack }: TyreGrab): number =>
    speedAt(contact.point, tyreAxes(frame, contact).forward) + winBack;

  /**
   * What a wheel's tyre has under it: the speed its push may stop, which the strained tread's own push carries on past,
   * and the car's share of mass along it; and the tyre's push by its rim's speed.
   */
  const groundUnder = (frame: BodyFrame, contact: WheelContact, grab: TyreGrab): WheelGround => {
    const { across, treadPush, pressing, grounded } = grab;
    const { forward } = tyreAxes(frame, contact);
    const carMassKg = effectiveMass(frame, contact.point, forward) / grounded;
    const answered = answeredAlong(frame, contact, grab);
    const { tyre } = car.wheels[contact.index]!;
    return {
      along: speedAt(contact.point, forward) - (treadPush * world.timestep) / carMassKg,
      carMassKg,
      push: (rimSpeed) => tyreForce(tyre, pressing, { along: answered, across, surface: rimSpeed }).along,
    };
  };

  /**
   * Turns one wheel by the drive and returns its push on the car along and across its contact by how the tyre slips
   * there, read from the body's motion before any tyre has pushed, so the order the wheels are listed in decides
   * nothing. The along push and the wheel's spin are stepped by `wheelStep`, which keeps the push within the slip it
   * would take out in the step, shared among the `grounded` wheels; the push across is held to the sideways slip alone.
   * A wheel of a band has been turned with its band, which gives it its push (`turnBands`).
   */
  const grip = (frame: BodyFrame, input: DriveInput, contact: WheelContact, load: TyreGrab) => {
    const { index, point } = contact;
    const { axle, forward } = tyreAxes(frame, contact);
    const { across, sideCap, pressing, band } = load;
    const applied = wheelTorques(input, index);
    const surface = band?.free ?? heldRate(wheelOf(index), applied, world.timestep) * radii[index]!;
    const along = answeredAlong(frame, contact, load);
    const sliding = clamp(
      tyreForce(car.wheels[index]!.tyre, pressing, { along, across, surface }).across * world.timestep,
      -sideCap,
      sideCap,
    );
    const impulse = band?.impulse ?? spinWheel(index, groundUnder(frame, contact, load), applied).impulse;
    return () => {
      body.applyImpulseAtPoint(vectorOf(scale(forward, impulse)), vectorOf(point), false);
      body.applyImpulseAtPoint(vectorOf(scale(axle, sliding)), vectorOf(point), false);
    };
  };

  /**
   * How far a tyre is left slipping once every tyre has pushed, against the slide `across` it met. Its rim and the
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
    const velocity = tupleOf(body.linvel());
    const speed = lengthOf(...velocity);
    if (speed > 0) {
      const slowed = resistance.dragDecel(speed) * car.massKg * world.timestep;
      body.applyImpulse(vectorOf(scale(velocity, -slowed / speed)), false);
    }
  };

  return {
    step(input: DriveInput) {
      const frame = frameOf();
      steerTo(input.steer);
      dragThrough();
      const casts = car.wheels.map((_, index) => cast(frame, index));
      const hung = hangWheels(
        coupling,
        casts.map((contact) => contact && rests[contact.index]! - contact.length),
        stiffness,
      );
      const contacts = casts.flatMap((contact, index) => (contact && hung[index]!.touching ? [contact] : []));
      hung.forEach(({ compression }, index) => {
        lengths[index] = rests[index]! - compression;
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
      // A loaded wheel on ground that pushes more up than sideways holds the car up; a wall beside a falling car does not.
      bearing = contacts.some(({ normal }, at) => pressings[at]! > 0 && normal[1] > lengthOf(normal[0], normal[2]));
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
      pressedOn.fill(0);
      contacts.forEach(({ index }, at) => {
        pressedOn[index] = Math.max(0, pressings[at]!);
      });
      // Every wheel's lateral impulse is worked out against the velocities of the start of the step, then all are applied.
      const motions = contacts.map((contact) => motionAt(frame, contact));
      creepOver(frame, contacts);
      const slides = contacts.map((contact, at) => slideOf(frame, contact, motions[at]!, pressings[at]!));
      const { demand, weights } = driveRequest(car, input, context.powertrain?.astern ?? false);
      const isGrounded = (index: number) => contacts.some((contact) => contact.index === index);
      // A wheel the belt holds is on the ground as far as the gearbox is concerned: the belt is.
      const onBelt = (index: number) => beltHeld(trackSides, index, isGrounded);
      const grabs = contacts.map(
        (_, at): TyreGrab => ({ ...slides[at]!, pressing: pressings[at]!, grounded: contacts.length }),
      );
      // Every wheel's and band's answer is measured against the velocities of the start of the step, before any tyre has
      // pushed.
      const grounds = car.wheels.map((): WheelGround | undefined => undefined);
      contacts.forEach((contact, at) => {
        grounds[contact.index] = groundUnder(frame, contact, grabs[at]!);
      });
      const turned = answerUnder(input, grounds);
      const coupled = couplingWith?.(context.powertrain?.selected.locks);
      const dealt = (driven: readonly number[]) => (coupled ? coupled(driven, turned) : driven);
      reading = context.powertrain?.step(demand, {
        speeds: spinRates,
        weights,
        answer: (driven) => dealt(driven).map((drive, index) => turned(index, drive)),
        grounded: onBelt,
      });
      torques = reading ? dealt(reading.torques) : [];
      const bandPushes = turnBands(input, grounds);
      spinFreeWheels(input, isGrounded);
      const pushes = contacts.map((contact, at) => {
        touching[contact.index] = true;
        loads[contact.index] = pressings[at]!;
        return grip(frame, input, contact, { ...grabs[at]!, band: bandPushes.get(contact.index) });
      });
      for (const push of pushes) {
        push();
      }
      contacts.forEach((contact, at) => {
        slips[contact.index] = slipLeft(frame, contact, motions[at]!.across);
      });
    },
    wheelSpeeds: () => [...spinRates],
    bearing: () => bearing,
    driveReading: () => readingNow(context.powertrain, reading),
    roadSpeed: () => context.powertrain?.roadSpeed(spinRates, radii),
    state(): RaycastState {
      return {
        model: 'raycast',
        steer,
        wheels: car.wheels.map((_, index) => {
          const footing = footings[index];
          return {
            spinRate: spinRates[index]!,
            creep: creeps[index]!,
            footing: footing ?? null,
            suspensionLength: lengths[index]!,
            load: loads[index]!,
            slip: slips[index]!,
            inContact: touching[index]!,
          };
        }),
        reading: reading ?? null,
      };
    },
    restore(state) {
      const saved = stateOfModel(state, 'raycast');
      steerTo(saved.steer);
      reading = saved.reading ?? undefined;
      creeps = saved.wheels.map(({ creep }) => creep);
      footings = saved.wheels.map(({ footing }) =>
        footing ? { onBody: [...footing.onBody], inWorld: [...footing.inWorld] } : undefined,
      );
      saved.wheels.forEach((wheel, index) => {
        spinRates[index] = wheel.spinRate;
        lengths[index] = wheel.suspensionLength;
        loads[index] = wheel.load;
        slips[index] = wheel.slip;
        touching[index] = wheel.inContact;
      });
    },
    wheelPoses(): readonly WheelPose[] {
      return car.wheels.map((_, index) => ({
        steer: headings[index]!,
        spinRadians: spins[index]!,
        suspensionMetres: RAYCAST_TUNING.parkedLengthMetres - lengths[index]!,
        inContact: touching[index]!,
        loadNewtons: loads[index]!,
        slip: slips[index]!,
      }));
    },
  };
};
