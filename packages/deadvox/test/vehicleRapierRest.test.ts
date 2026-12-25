/**
 * Whether the production port's cars come to rest by the motion owner's own rule, however they lie, and what a car
 * short of wheels does.
 */

import {
  atRest,
  type BodyPose,
  type DriveInput,
  type MotionStep,
  type RestState,
  restStep,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, World } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODEL_NAMES, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import type { TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { scale } from './snapshotTestSupport.ts';
import {
  bodyOf,
  buildCar,
  type Driven,
  driveCar,
  flat,
  GROUND_TOP,
  loadSolver,
  lowest,
  poseOfPlacement,
  WALL_FACE,
  walled,
  worldPoints,
  yawed,
} from './vehicleRapierSupport.ts';
import {
  colliderDescsOf,
  GRAVITY,
  GROUND_BLOCK,
  HARD,
  type ParkedCar,
  parkedCars,
  sharedRegistry,
  sourceOf,
  TERRACED,
  windowPatches,
} from './vehicleTestSupport.ts';

/** The longest a car may take to come to rest. */
const REST_LIMIT_SECONDS = 40;
/** How long a car at rest is watched for staying there. */
const STAYS_SECONDS = 3;
/** How far above its parked pose a car short of wheels is dropped from. */
const DROP_METRES = 0.3;
/** How far, and how far round, a car that came to rest may drift. */
const STILL_METRES = 0.01;
const STILL_RADIANS = 0.01;
const DRIVE_SECONDS = 3;
const STOPPED_SPEED = 0.05;
/** A lean near the most at which a leaning hull's springs still hold. */
const LEAN_RADIANS = 0.95;
/** How far the solver lets a hull that rests on the ground sink into it or hover over it. */
const TOUCHING_METRES = 0.02;
/** What the solver may let a landing car sink into its terrain, and how far its lowest point may hover. */
const CONTACT_METRES = 0.05;
/** How long a dropped build is given before its landing is judged. */
const LANDING_SECONDS = 8;
/** How far a car that does not drive may be shuffled by what is asked of it. */
const STAYS_METRES = 0.1;

const registry = sharedRegistry();

const PARKED: Partial<DriveInput> = { handbrake: true };

/** Steps until the car is at rest and held up, by the rule the motion owner parks by. */
const settles = (driven: Driven, each: (step: ReturnType<Driven['step']>) => void = () => undefined): boolean => {
  let rest: RestState | undefined;
  for (let tick = 0; tick < REST_LIMIT_SECONDS / STEP_SECONDS; tick++) {
    const last = driven.step(PARKED);
    each(last);
    rest = restStep(rest, last.pose, false);
    if (atRest(rest, STEP_SECONDS) && last.heldUp) {
      return true;
    }
  }
  return false;
};

/** `pose` lifted or lowered until the lowest point of the car's shape is `clear` metres above `height`. */
const standing = (
  car: ParkedCar,
  source: TerrainSource,
  pose: BodyPose,
  { height, clear = 0.1 }: { height: number; clear?: number },
): BodyPose => {
  const probe = driveCar(car, source, { registry, pose });
  const y = pose.position.y + height + clear - lowest(probe, pose);
  probe.port.release();
  return { ...pose, position: { ...pose.position, y } };
};

/** The build of each kind of running gear: sprung alone, on beam axles, on a bogie and on tracks. */
const RUNNING_GEAR = ['saloon', 'classic_4x4', 'military_cargo_truck_bogie', 'cv9040'];

const builds = () => parkedCars(registry).filter(({ blueprint }) => RUNNING_GEAR.includes(blueprint));

beforeAll(async () => void (await loadSolver()));

describe('each kind of running gear comes to rest', () => {
  const overturned = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI);
  for (const [name, rotation] of [
    ['upright', yawed(0)],
    ['overturned', overturned],
  ] as const) {
    it(name, () => {
      const cars = builds();
      expect(cars).toHaveLength(RUNNING_GEAR.length);
      for (const car of cars) {
        const { x, y, z, w } = rotation;
        const placed = { ...poseOfPlacement(car.placement), rotation: { x, y, z, w } };
        const driven = driveCar(car, flat(), { registry, pose: standing(car, flat(), placed, { height: GROUND_TOP }) });
        expect.soft(settles(driven), car.blueprint).toBe(true);
        driven.port.release();
      }
    });
  }

  it('high-centred on a ridge under its belly', () => {
    for (const car of builds()) {
      const placed = { ...poseOfPlacement(car.placement), rotation: { x: 0, y: 0, z: 0, w: 1 } };
      const middle = Math.floor((placed.position.z + car.model.centreOfMass[2]) / scale.blockSize);
      const ridge = sourceOf((_, z) => GROUND_BLOCK + (z === middle || z === middle - 1 ? 2 : 0), HARD);
      const pose = standing(car, ridge, placed, { height: GROUND_TOP + 2 * scale.blockSize });
      const driven = driveCar(car, ridge, { registry, pose });
      expect.soft(settles(driven), car.blueprint).toBe(true);
      driven.port.release();
    }
  });
});

/** A ray that lands on the seam between two terrain shapes can slip through, so a miss is retried aside. */
const SEAM_RETRY_METRES = 1e-3;

/** The top of the ground around `centre`, probed in a world of its own holding nothing but its terrain. */
const groundAround = (source: TerrainSource, centre: BodyPose['position']) => {
  const world = new World({ x: 0, y: 0, z: 0 });
  const reach = { halfMetres: 8, belowMetres: 6, aboveMetres: 8 };
  for (const desc of colliderDescsOf(windowPatches(source, { centre, reach }))) {
    world.createCollider(desc);
  }
  // Rays see only what a step has put in the query pipeline.
  world.step();
  const from = centre.y + 4;
  const top = (x: number, z: number): number => {
    for (const aside of [0, SEAM_RETRY_METRES]) {
      const hit = world.castRay(new Ray({ x: x + aside, y: from, z: z + aside }, { x: 0, y: -1, z: 0 }), 100, true);
      if (hit) {
        return from - hit.timeOfImpact;
      }
    }
    throw new Error(`no ground at ${x}, ${z}`);
  };
  return { top, free: () => world.free() };
};

/** Where each wheel reaches down to the ground as `step` leaves it: a radius below its centre, down the body's axis. */
const wheelBottoms = (driven: Driven, { pose, wheels }: MotionStep): Vector3[] =>
  driven.car.model.wheels.map(({ axle, rollingRadiusMetres }, index) =>
    new Vector3(...axle)
      .add(new Vector3(0, wheels[index]!.suspensionMetres - rollingRadiusMetres, 0))
      .applyQuaternion(new Quaternion().copy(pose.rotation))
      .add(new Vector3().copy(pose.position)),
  );

describe('a build dropped on terraced ground', () => {
  it('lands without passing through it, comes to rest on it and stops turning', () => {
    const car = builds().find(({ blueprint }) => blueprint === 'classic_4x4')!;
    // Ramps, over a corner where terraces meet, so the build lands on ground at more than one height.
    const source = sourceOf(TERRACED);
    const parked = poseOfPlacement(car.placement);
    const over = { ...parked, position: { ...parked.position, x: 0, z: 0 } };
    const pose = standing(car, source, over, { height: GROUND_TOP + 2 * scale.blockSize, clear: 1 });
    const driven = driveCar(car, source, { registry, pose });
    const ground = groundAround(source, pose.position);
    const clearances = (points: readonly Vector3[]): number[] => points.map(({ x, y, z }) => y - ground.top(x, z));
    let deepest = Number.POSITIVE_INFINITY;
    let centreAbove = Number.POSITIVE_INFINITY;
    const watch = (step: MotionStep): void => {
      const centre = new Vector3(...car.model.centreOfMass)
        .applyQuaternion(new Quaternion().copy(step.pose.rotation))
        .add(new Vector3().copy(step.pose.position));
      centreAbove = Math.min(centreAbove, centre.y - ground.top(centre.x, centre.z));
      // The shape alone: a sprung wheel is a ray, and its drawn tyre may dip while a landing bottoms its spring out.
      deepest = Math.min(deepest, ...clearances(worldPoints(driven, step.pose)));
    };
    // Read from where the car goes: a resting body's own velocity keeps what gravity gives it each step.
    const steps = LANDING_SECONDS / STEP_SECONDS;
    const secondAgo = steps - 1 - 1 / STEP_SECONDS;
    let rest: RestState | undefined;
    let before: MotionStep | undefined;
    let last: MotionStep | undefined;
    for (let tick = 0; tick < steps; tick++) {
      last = driven.step(PARKED);
      watch(last);
      rest = restStep(rest, last.pose, false);
      if (tick === secondAgo) {
        before = last;
      }
    }
    const rested = atRest(rest!, STEP_SECONDS) && last!.heldUp;
    const spin = bodyOf(driven).angvel();
    const bottoms = wheelBottoms(driven, last!);
    const heights = bottoms.map(({ x, z }) => ground.top(x, z));
    const resting = Math.min(...clearances([...worldPoints(driven, last!.pose), ...bottoms]));
    driven.port.release();
    ground.free();

    expect(rested, 'it has not come to rest').toBe(true);
    expect(Math.max(...heights) - Math.min(...heights), 'its wheels found one level').toBeGreaterThan(0.1);
    expect(centreAbove, 'the body passed through the terrain').toBeGreaterThan(0);
    expect(deepest, 'it sank into the terrain').toBeGreaterThan(-CONTACT_METRES);
    expect(resting, 'it rests sunk in the terrain').toBeGreaterThan(-CONTACT_METRES);
    expect(resting, 'it hangs above the terrain').toBeLessThan(CONTACT_METRES);
    expect(placeOf(last!).distanceTo(placeOf(before!)), 'it still moves').toBeLessThan(STOPPED_SPEED);
    expect(turnOf(last!).angleTo(turnOf(before!)), 'it still turns').toBeLessThan(STOPPED_SPEED);
    expect(Math.hypot(spin.x, spin.y, spin.z), 'its body still spins').toBeLessThan(STOPPED_SPEED);
  });
});

describe('a car on its side with its wheels against a wall', () => {
  it('is not held up while it falls', () => {
    for (const car of builds()) {
      // Rolled so that the bottoms of the wheels point at the wall.
      const roll = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 2);
      const at = poseOfPlacement(car.placement);
      const { x, y, z, w } = roll;
      const wheels = Math.max(
        ...car.model.wheels.map(
          ({ axle, rollingRadiusMetres }) => new Vector3(...axle).applyQuaternion(roll).x + rollingRadiusMetres,
        ),
      );
      const placed = {
        position: { ...at.position, x: WALL_FACE - wheels + 0.01 },
        rotation: { x, y, z, w },
      };
      const pose = standing(car, walled('x'), placed, { height: GROUND_TOP, clear: 3 });
      const driven = driveCar(car, walled('x'), { registry, pose });
      let airborne = 0;
      let held = 0;
      for (let tick = 0; tick < 1 / STEP_SECONDS; tick++) {
        const last = driven.step(PARKED);
        if (lowest(driven, last.pose) > GROUND_TOP + 0.2) {
          airborne += 1;
          held += last.heldUp ? 1 : 0;
        }
      }
      expect.soft(airborne, car.blueprint).toBeGreaterThan(10);
      expect.soft(held, car.blueprint).toBe(0);
      driven.port.release();
    }
  });
});

/** The body's motion and height, in joules: the springs only give back what they took from these. */
const energyOf = (driven: Driven): number => {
  const { body } = driven.port.snapshot() as RapierPortState;
  const solved = driven.port.world()!.getRigidBody(body);
  const rotation = new Quaternion().copy(solved.rotation());
  const spin = new Vector3().copy(solved.angvel()).applyQuaternion(rotation.clone().invert());
  const { massKg, inertiaDiagonal, centreOfMass } = driven.car.model;
  const [ix, iy, iz] = inertiaDiagonal;
  const height = new Vector3(...centreOfMass).applyQuaternion(rotation).y + solved.translation().y;
  const { x, y, z } = solved.linvel();
  return (
    massKg * ((x * x + y * y + z * z) / 2 + GRAVITY * height) +
    (ix * spin.x * spin.x + iy * spin.y * spin.y + iz * spin.z * spin.z) / 2
  );
};

type Lost = 'oneFront' | 'oneRear' | 'bothFront' | 'all';

/** `blueprint` without the wheels `lost` names. */
const shortOf = (blueprint: string, lost: Lost): ParkedCar => {
  const { wheels } = buildCar(registry, blueprint).model;
  const front = wheels.filter(({ axle }) => axle[2] > 0);
  const gone = {
    oneFront: front.slice(0, 1),
    oneRear: wheels.filter((wheel) => !front.includes(wheel)).slice(0, 1),
    bothFront: front,
    all: wheels,
  }[lost];
  const car = buildCar(registry, blueprint, { absent: gone.map(({ fittingId }) => fittingId!) });
  const removed = new Set(gone.map(({ fittingId }) => fittingId));
  const kept = wheels.map(({ fittingId }) => fittingId).filter((id) => !removed.has(id));
  if (gone.length === 0 || car.model.wheels.map(({ fittingId }) => fittingId).join() !== kept.join()) {
    throw new Error(`${blueprint} did not lose just the wheels asked for`);
  }
  return car;
};

/** The fastest the solver may push a shape out of what it overlaps, in metres a second. */
const PUSH_SPEED = 0.5;

/**
 * What a hull landing on the ground may add in the step the solver pushes it out: a push lifts the car for one step and
 * can leave it moving at that speed.
 */
const impactEnergy = (massKg: number): number => massKg * (GRAVITY * PUSH_SPEED * STEP_SECONDS + PUSH_SPEED ** 2 / 2);

/** A car short of wheels, dropped from just above its standing height, its engine running or not. */
const dropped = (car: ParkedCar, contactModel: ContactModelName, engine: 'running' | 'off'): Driven => {
  const pose = poseOfPlacement(car.placement, DROP_METRES);
  return driveCar(car, flat(), { registry, pose, contactModel, from: { running: engine === 'running' } });
};

/** Whether every number of the car's motion and of its wheels is one. */
const finite = (driven: Driven, { pose, velocity, wheels }: MotionStep): boolean =>
  [
    ...Object.values(pose.position),
    ...Object.values(pose.rotation),
    ...Object.values(velocity),
    ...Object.values(bodyOf(driven).angvel()),
    ...wheels.flatMap(({ steer, spinRadians, suspensionMetres, loadNewtons, slip }) => [
      steer.sin,
      steer.cos,
      spinRadians,
      suspensionMetres,
      loadNewtons ?? 0,
      slip ?? 0,
    ]),
  ].every(Number.isFinite);

const turnOf = ({ pose }: MotionStep): Quaternion => new Quaternion().copy(pose.rotation);
const placeOf = ({ pose }: MotionStep): Vector3 => new Vector3().copy(pose.position);

// The arcade model's alone: it holds a leaning hull by springs along the ground's normal.
describe('a car short of wheels under the arcade model', () => {
  it('meets the ground with a spring not yet pressed when its hull slides in leaning', () => {
    const car = shortOf('saloon', 'bothFront');
    const driven = dropped(car, 'arcade', 'off');
    driven.step(PARKED);
    const body = bodyOf(driven);
    const lean = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), LEAN_RADIANS);
    const { axle, rollingRadiusMetres: radius } = car.model.wheels[0]!;
    const leant = new Vector3(...axle).applyQuaternion(lean);
    const loads: number[] = [];
    // Its first wheel's axle is brought down to the ground from well out of the spring's reach.
    for (let height = 2 * (radius + DROP_METRES); height > radius; height -= 0.01) {
      body.setRotation(lean, true);
      body.setTranslation({ x: -leant.x, y: GROUND_TOP + height - leant.y, z: -leant.z }, true);
      body.setLinvel({ x: 1, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      const wheel = driven.step(PARKED).wheels[0]!;
      if (wheel.inContact) {
        loads.push(wheel.loadNewtons!);
      }
    }
    driven.port.release();
    expect(loads[0]).toBe(0);
    expect(loads.at(-1)).toBeGreaterThan(0);
  });
});

describe.each(CONTACT_MODEL_NAMES)('a car short of wheels under the %s model', (contact) => {
  it.each([
    ['saloon', 'oneFront'],
    ['saloon', 'oneRear'],
    ['saloon', 'bothFront'],
    ['saloon', 'all'],
    // Its axles are one piece each, so a wheel gone leaves a beam short of an end, and its rear still drives.
    ['classic_4x4', 'oneFront'],
    ['classic_4x4', 'bothFront'],
    ['classic_4x4', 'all'],
  ] as const)(
    '%s short of %s comes to rest, stays there gaining no energy and stays finite when driven',
    (blueprint, lost) => {
      const car = shortOf(blueprint, lost);
      const parked = dropped(car, contact, 'off');
      const given = energyOf(parked);
      let most = Number.NEGATIVE_INFINITY;
      let allFinite = true;
      const rested = settles(parked, (step) => {
        most = Math.max(most, energyOf(parked));
        allFinite &&= finite(parked, step);
      });
      expect(rested).toBe(true);
      const settled = energyOf(parked);
      const at = parked.step(PARKED);
      allFinite &&= finite(parked, at);
      let regained = 0;
      let moved = 0;
      let turned = 0;
      for (let tick = 0; tick < STAYS_SECONDS / STEP_SECONDS; tick++) {
        const last = parked.step(PARKED);
        allFinite &&= finite(parked, last);
        regained = Math.max(regained, energyOf(parked) - settled);
        moved = Math.max(moved, placeOf(last).distanceTo(placeOf(at)));
        turned = Math.max(turned, turnOf(last).angleTo(turnOf(at)));
      }
      parked.port.release();

      const driven = dropped(car, contact, 'running');
      for (let tick = 0; tick < DRIVE_SECONDS / STEP_SECONDS; tick++) {
        const last = driven.step({ throttle: 1, steer: 1 });
        allFinite &&= finite(driven, last);
      }
      driven.port.release();

      expect(allFinite).toBe(true);
      // Under a tenth of what one landing may add, so a creep or a bounce shows.
      expect(regained).toBeLessThanOrEqual(impactEnergy(car.model.massKg) / 10);
      expect(most).toBeLessThanOrEqual(given + impactEnergy(car.model.massKg));
      expect(moved).toBeLessThan(STILL_METRES);
      expect(turned).toBeLessThan(STILL_RADIANS);
    },
  );

  it('driven by its front wheels, with both gone, rests on its hull and does not drive', () => {
    const car = shortOf('saloon', 'bothFront');
    expect(car.model.wheels).not.toEqual([]);
    expect(car.model.wheels.filter(({ leg }) => leg !== undefined)).toEqual([]);
    const driven = dropped(car, contact, 'running');
    expect(settles(driven)).toBe(true);
    const rested = driven.step(PARKED);
    // Its centre of mass is ahead of the wheels it has left, so the ground must hold its nose.
    const clearance = lowest(driven, rested.pose) - GROUND_TOP;
    let fastest = 0;
    let last = rested;
    for (let tick = 0; tick < DRIVE_SECONDS / STEP_SECONDS; tick++) {
      last = driven.step({ throttle: 1 });
      fastest = Math.max(fastest, Math.hypot(last.velocity.x, last.velocity.z));
    }
    driven.port.release();
    expect(Math.abs(clearance)).toBeLessThan(TOUCHING_METRES);
    expect(fastest).toBeLessThan(STOPPED_SPEED);
    expect(placeOf(last).distanceTo(placeOf(rested))).toBeLessThan(STAYS_METRES);
  });

  it('that drives on without its steered wheels goes the same way whatever is steered', () => {
    const car = shortOf('military_cargo_truck', 'bothFront');
    expect(car.model.wheels.some((wheel) => wheel.steered)).toBe(false);
    const drivenWith = (steer: number) => {
      const driven = dropped(car, contact, 'running');
      const start = placeOf(driven.step(PARKED));
      const last = driven.run(DRIVE_SECONDS / STEP_SECONDS, { throttle: 1, steer });
      driven.port.release();
      return { went: placeOf(last).sub(start).setY(0).length(), end: placeOf(last), turn: turnOf(last) };
    };
    const [straight, steered] = [drivenWith(0), drivenWith(1)];
    expect(straight.went).toBeGreaterThan(1);
    expect(steered.end.distanceTo(straight.end)).toBeLessThan(STILL_METRES);
    expect(steered.turn.angleTo(straight.turn)).toBeLessThan(STILL_RADIANS);
  });
});
