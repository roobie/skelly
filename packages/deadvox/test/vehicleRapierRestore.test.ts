/**
 * The production port's save and restore, and the ground it reads: a restored drive goes on as the one it was taken
 * from, and the ground under a moving car may change.
 */

import { boxSource, convexPiece } from '@skelly/engine/internal/core/convexQuery.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { parkedPlacementOf } from '@skelly/engine/internal/core/vehicleCarModel.ts';
import { type BodyPose, carriedPose } from '@skelly/engine/internal/core/vehiclePose.ts';
import { vehiclePartSweep } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { judgeVehiclePart } from '@skelly/engine/internal/game/vehiclePartAction.ts';
import { VIEW_RADIUS_BOUNDS_M } from '@skelly/engine/session';
import type { DriveInput, MotionStep, ObstacleSource } from '@skelly/engine/vehicles';
import { chunksFor, toChunk, World } from '@skelly/engine/world';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { carHull } from '../src/vehicleMotion/carHulls.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODEL_NAMES, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { type RapierPortState, SOLVER_UNITS } from '../src/vehicleMotion/rapierPort.ts';
import { loadVehiclePhysics } from '../src/vehicleMotion/vehiclePhysics.ts';
import { fixtureHatch } from './fixtureCar.ts';
import { createRuntime, scale } from './snapshotTestSupport.ts';
import {
  againstWall,
  bodyOf,
  buildCar,
  type Driven,
  driveCar,
  flat,
  loadSolver,
  poseOfPlacement,
  throwAt,
  unitOf,
  WALL,
  walled,
  worldPoints,
  yawed,
} from './vehicleRapierSupport.ts';
import { DRIVES, type Drive, type DriveName, editableGround, voxelCells } from './vehicleRestoreDrives.ts';
import { api, GROUND_BLOCK, HARD, parkedCars, sharedRegistry, sourceOf } from './vehicleTestSupport.ts';

const registry = sharedRegistry();
const carOf = (id: string) => parkedCars(registry).find(({ blueprint }) => blueprint === id)!;
const saloon = () => carOf('saloon');

const seconds = (value: number): number => Math.round(value / STEP_SECONDS);
const TURNING: Partial<DriveInput> = { throttle: 1, steer: 1 };

/** The solver settings the port chose, which a restored world must have again. */
const settingsOf = (driven: Driven): number[] => {
  const { lengthUnit, normalizedAllowedLinearError, normalizedPredictionDistance } =
    driven.port.world()!.integrationParameters;
  return [lengthUnit, normalizedAllowedLinearError, normalizedPredictionDistance];
};

/** Each step's facts, without how far each wheel is drawn turned, which nothing simulated reads. */
const trace = (driven: Driven, input: Partial<DriveInput>, steps: number) =>
  Array.from({ length: steps }, () => {
    const { wheels, ...step } = driven.step(input);
    return { ...step, wheels: wheels.map(({ spinRadians: _drawn, ...wheel }) => wheel) };
  });

/** Everything a save of the car holds, as it comes back out of a file. */
const saveOf = (driven: Driven) =>
  JSON.parse(JSON.stringify({ port: driven.port.snapshot(), powertrain: driven.powertrain!.state() })) as {
    port: RapierPortState;
    powertrain: NonNullable<Driven['powertrain']> extends { state: () => infer State } ? State : never;
  };

beforeAll(async () => void (await loadSolver()));

describe('a restored drive', () => {
  it.each(['saloon', 'military_cargo_truck_bogie', 'cv9040'])('%s goes on mid-drive as it would have', (id) => {
    const car = carOf(id);
    const source = flat();
    const original = driveCar(car, source, { registry });
    original.run(seconds(2));
    original.run(seconds(2), TURNING);
    const saved = saveOf(original);
    const expected = trace(original, TURNING, seconds(2));
    const settings = settingsOf(original);
    original.port.release();

    const restored = driveCar(car, source, { registry, from: saved.powertrain });
    restored.port.restore(saved.port);
    expect(settingsOf(restored)).toEqual(settings);
    expect(trace(restored, TURNING, seconds(2))).toEqual(expected);
    restored.port.release();
  });

  it('goes on while being eased out of a wall as it would have', () => {
    const car = saloon();
    const source = walled('x');
    const pose = againstWall(registry, car, { axis: 'x', overlap: 0.3 });
    const original = driveCar(car, source, { registry, pose });
    original.run(seconds(0.5));
    const saved = saveOf(original);
    const expected = trace(original, {}, seconds(2));
    // The car was still on its way out when saved.
    expect(expected.at(-1)!.pose.position.x).toBeLessThan(expected[0]!.pose.position.x);
    original.port.release();

    const restored = driveCar(car, source, { registry, pose, from: saved.powertrain });
    restored.port.restore(saved.port);
    expect(trace(restored, {}, seconds(2))).toEqual(expected);
    restored.port.release();
  });

  it.each([-0.001, 0, 0.001])(
    'goes on as it would have from %f m/s off the speed the solver unit changes at',
    (off) => {
      const car = saloon();
      const source = flat();
      const original = driveCar(car, source, { registry });
      original.run(seconds(2));
      const { x, y, z, w } = original.step().pose.rotation;
      const nose = new Vector3(0, 0, 1)
        .applyQuaternion(new Quaternion(x, y, z, w))
        .setY(0)
        .normalize();
      throwAt(original, nose.multiplyScalar(SOLVER_UNITS.fromSpeed + off));
      const saved = saveOf(original);
      const expected = trace(original, TURNING, seconds(2));
      original.port.release();

      const restored = driveCar(car, source, { registry, from: saved.powertrain });
      restored.port.restore(saved.port);
      const first = trace(restored, TURNING, 1);
      expect(unitOf(restored)).toBe(off < 0 ? SOLVER_UNITS.slow : SOLVER_UNITS.fast);
      expect([...first, ...trace(restored, TURNING, seconds(2) - 1)]).toEqual(expected);
      restored.port.release();
    },
  );

  it('takes in ground edited before its first step, also through a second save taken before it', () => {
    const car = saloon();
    let dug = false;
    const source = sourceOf(() => (dug ? GROUND_BLOCK - 4 : GROUND_BLOCK), HARD);
    const original = driveCar(car, source, { registry });
    const settled = original.run(seconds(3));
    const saved = saveOf(original);
    const restored = driveCar(car, source, { registry, from: saved.powertrain });
    restored.port.restore(saved.port);

    dug = true;
    const at = settled.pose.position;
    const column = (metres: number) => Math.floor(metres / scale.blockSize);
    source.fire({
      min: [column(at.x) - 10, 0, column(at.z) - 10],
      max: [column(at.x) + 10, GROUND_BLOCK + 1, column(at.z) + 10],
    });
    const again = saveOf(restored);
    const reloaded = driveCar(car, source, { registry, from: again.powertrain });
    reloaded.port.restore(again.port);

    const expected = trace(original, {}, seconds(2));
    expect(expected.at(-1)!.pose.position.y).toBeLessThan(at.y - scale.blockSize);
    expect(trace(restored, {}, seconds(2))).toEqual(expected);
    expect(trace(reloaded, {}, seconds(2))).toEqual(expected);
    original.port.release();
    restored.port.release();
    reloaded.port.release();
  });

  it('goes on as it would have when saved between an edit and the pieces being rebuilt', () => {
    const car = saloon();
    let dug = false;
    const source = sourceOf((x, z) => GROUND_BLOCK + Math.floor(x / 8) + Math.floor(z / 10) - (dug ? 1 : 0));
    const original = driveCar(car, source, { registry });
    original.run(seconds(2));
    original.run(seconds(1), TURNING);
    dug = true;
    const at = original.step(TURNING).pose.position;
    const column = (metres: number) => Math.floor(metres / scale.blockSize);
    source.fire({
      min: [column(at.x) - 40, 0, column(at.z) - 40],
      max: [column(at.x) + 40, GROUND_BLOCK + 40, column(at.z) + 40],
    });
    original.step(TURNING);
    const saved = saveOf(original);
    expect(saved.port.terrain.stale.length).toBeGreaterThan(0);
    const expected = trace(original, TURNING, seconds(2));
    original.port.release();

    const restored = driveCar(car, source, { registry, from: saved.powertrain });
    restored.port.restore(saved.port);
    expect(trace(restored, TURNING, seconds(2))).toEqual(expected);
    restored.port.release();
  });
});

describe('ground under a moving car', () => {
  it('is read only from the columns the port asks for, before and after a restore', () => {
    const car = saloon();
    let allowed: Set<string> | undefined;
    const open = flat();
    const source = {
      ...open,
      blockAt: (x: number, y: number, z: number) => {
        if (allowed && !allowed.has(`${toChunk(x)},${toChunk(z)}`)) {
          throw new Error(`Column ${toChunk(x)},${toChunk(z)} was not asked for`);
        }
        return open.blockAt(x, y, z);
      },
    };
    const ask = (driven: Driven, at: MotionStep['pose']) => {
      allowed = new Set(driven.port.groundNeeded(at, { x: 0, y: 0, z: 0 }).map(([cx, cz]) => `${cx},${cz}`));
    };
    const drive = (driven: Driven, from: MotionStep['pose'], steps: number) => {
      let pose = from;
      for (let tick = 0; tick < steps; tick++) {
        ask(driven, pose);
        ({ pose } = driven.step(TURNING));
      }
      return pose;
    };
    const start = poseOfPlacement(car.placement);
    const original = driveCar(car, source, { registry });
    const pose = drive(original, start, seconds(6));
    expect(Math.hypot(pose.position.x - start.position.x, pose.position.z - start.position.z)).toBeGreaterThan(2);
    const saved = saveOf(original);
    original.port.release();
    allowed = undefined;
    const restored = driveCar(car, source, { registry, from: saved.powertrain });
    restored.port.restore(saved.port);
    drive(restored, pose, seconds(3));
    restored.port.release();
  });

  it('lies within the smallest view radius a run accepts', async () => {
    const physics = await loadVehiclePhysics();
    const radiusChunks = chunksFor(scale, VIEW_RADIUS_BOUNDS_M.min);
    const engine = { simulationWorld: new World(), registry, config: { scale, radiusChunks } };
    expect(() => physics(engine as unknown as Parameters<typeof physics>[0])).not.toThrow();
  });
});

/** `value` with every negative zero made zero, which no file keeps apart. */
const unsigned = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(unsigned);
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, unsigned(held)]));
  }
  return value === 0 ? 0 : value;
};

/**
 * What the next step of `driven` reads beside the solver's own world, as it is in memory: the port's kept state, the
 * drivetrain's and the body's turning. The world is not encoded for it, which would cost more than the step.
 */
const keptBy = (driven: Driven) => {
  const world = driven.port.world()!;
  const take = world.takeSnapshot;
  world.takeSnapshot = () => new Uint8Array();
  try {
    const { solver: _unread, ...port } = driven.port.snapshot() as RapierPortState;
    const { x, y, z } = bodyOf(driven).angvel();
    return unsigned({ port, powertrain: driven.powertrain!.state(), turning: { x, y, z } });
  } finally {
    world.takeSnapshot = take;
  }
};

/** The bit-for-bit facts of one step of `driven`, and what it leaves kept. */
const factsAfter = (driven: Driven, input: Partial<DriveInput>) => {
  const [step] = trace(driven, input, 1);
  return { step: unsigned(step!), kept: keptBy(driven) };
};

const DOOR = 'front_door_near';
const shutSaloon = () => buildCar(registry, 'saloon');
const openSaloon = () => buildCar(registry, 'saloon', { open: [DOOR] });

/** Flat ground with a post ahead of the car and clear of its side, which only its open door reaches out to. */
const postBeside = () => sourceOf((x, z) => GROUND_BLOCK + (x === 2 && z === 3 ? 4 : 0), HARD);

const settled = (car: ReturnType<typeof shutSaloon>, contactModel?: ContactModelName) => {
  const driven = driveCar(car, postBeside(), { registry, ...(contactModel && { contactModel }) });
  driven.run(seconds(2));
  return driven;
};

/** Too fast for the post to be met gently: more than the post's width in one step. */
const AT_POST = { x: 45, y: 0, z: 0 };

/** The collider of the door's own envelope. */
const doorCollider = (driven: Driven) => {
  const { collider } = driven.port.envelopes().find(({ fittingId, part }) => fittingId === DOOR && part === 'body')!;
  return driven.port.world()!.getCollider(collider);
};

const contactsOfDoor = (driven: Driven): number => {
  const world = driven.port.world()!;
  const door = doorCollider(driven);
  let contacts = 0;
  world.contactPairsWith(door, (other) => {
    world.contactPair(door, other, (manifold) => {
      contacts += manifold.numContacts();
    });
  });
  return contacts;
};

/** Read from the solver: the shape a collider was made with is cached on this side of it. */
const hullsOf = (driven: Driven) =>
  driven.port.envelopes().map(({ collider }) => [...driven.port.world()!.getCollider(collider).vertices()]);

/** The open car driven into the post and held there by its door. */
const heldAtPost = (contactModel?: ContactModelName) => {
  const driven = settled(openSaloon(), contactModel);
  driven.run(seconds(2), { throttle: 1 });
  return driven;
};

/** Gives the moving car of `driven` the shape of `to`, the same build standing otherwise, which must be taken. */
const reshape = (driven: Driven, to: ReturnType<typeof shutSaloon>): void => {
  if (driven.port.reshape(1, to.vehicle)) {
    throw new Error('The car refused the shape');
  }
};

/** The corners of the door's envelope in the world, as `driven` lies. */
const doorPoints = (driven: Driven): Vector3[] => {
  const { x, y, z } = bodyOf(driven).translation();
  const turn = bodyOf(driven).rotation();
  const { points } = driven.port.envelopes().find(({ fittingId, part }) => fittingId === DOOR && part === 'body')!;
  return points.map(([px, py, pz]) =>
    new Vector3(px, py, pz).applyQuaternion(new Quaternion(turn.x, turn.y, turn.z, turn.w)).add(new Vector3(x, y, z)),
  );
};

/** A box standing where `boxes` says, which may change, as the only thing about the car. */
const standingThings = () => {
  const things: { centre: Vec3; half: Vec3 }[] = [];
  let changed = false;
  const source: ObstacleSource = {
    changed: () => {
      const was = changed;
      changed = false;
      return was;
    },
    near: () => ({
      obstacles: things.map(({ centre, half }, index) => ({
        key: `thing:${index}`,
        signature: centre.join(),
        build: false,
        shapes: [{ kind: 'box', centre, half, yaw: 0 }],
      })),
      examined: things.length,
    }),
  };
  const stand = (centre: Vec3, half: Vec3) => {
    things.push({ centre, half });
    changed = true;
  };
  return { source, stand, clear: () => void things.splice(0) };
};

const parkedOnFlat = (car: ReturnType<typeof shutSaloon>, obstacles?: ObstacleSource, source = flat()) => {
  const driven = driveCar(car, source, { registry, ...(obstacles && { obstacles }) });
  driven.run(seconds(2));
  return driven;
};

/** A saloon of a runtime of its own, carried to where the solver has a car's body at `pose`. */
const carriedTo = (pose: BodyPose, { open = false }: { open?: boolean } = {}) => {
  const { inventory, player } = createRuntime(undefined, false, undefined, { registry });
  const vehicleId = inventory.registerVehicle({
    placementKey: 'carried.saloon',
    blueprint: 'saloon',
    origin: [0, GROUND_BLOCK + 1, 0],
    facing: 'n',
  });
  inventory.vehicles.setOpen(registry, vehicleId, DOOR, open);
  const placed = inventory.vehicles.get(vehicleId)!;
  inventory.vehicles.carry(vehicleId, {
    pose: carriedPose(parkedPlacementOf(placed, scale.blockSize), pose),
    moving: false,
  });
  return { inventory, player, vehicleId };
};

/** The middle of where the open door stands, read off a car of its own. */
const whereDoorOpens = (): Vec3 => {
  const probe = parkedOnFlat(openSaloon());
  const points = doorPoints(probe);
  probe.port.release();
  const middle = points.reduce((sum, point) => sum.add(point), new Vector3()).divideScalar(points.length);
  return [middle.x, middle.y, middle.z];
};

describe('a moving car asked for a doorway something stands in', () => {
  it.each(['ground', 'a thing'] as const)('is refused it by %s, and nothing changes', (what) => {
    const [x, y, z] = whereDoorOpens();
    const column = [x, z].map((value) => Math.floor(value / scale.blockSize));
    let raised = false;
    const things = standingThings();
    const ground = sourceOf((bx, bz) => GROUND_BLOCK + (raised && bx === column[0] && bz === column[1] ? 4 : 0), HARD);
    const driven = parkedOnFlat(shutSaloon(), things.source, ground);
    if (what === 'ground') {
      raised = true;
    } else {
      things.stand([x, y, z], [0.1, 0.5, 0.1]);
    }
    const before = saveOf(driven);
    const hulls = hullsOf(driven);
    expect(driven.port.reshape(1, openSaloon().vehicle)).toBe('inTheWay');
    expect(saveOf(driven)).toEqual(before);
    expect(hullsOf(driven)).toEqual(hulls);

    raised = false;
    things.clear();
    reshape(driven, openSaloon());
    driven.port.release();
  });

  it('is refused it by a thing its new hull would reach only shallowly into, and nothing changes', () => {
    const probe = parkedOnFlat(openSaloon());
    const out = Math.sign(whereDoorOpens()[2] - bodyOf(probe).translation().z);
    const tip = doorPoints(probe).toSorted((a, b) => (b.z - a.z) * out)[0]!;
    probe.port.release();
    const things = standingThings();
    const driven = parkedOnFlat(shutSaloon(), things.source);
    // Well inside what the solver leaves between shapes that only touch, which is no room for a new shape.
    const [depth, half] = [0.002, 0.1];
    things.stand([tip.x, tip.y, tip.z + out * (half - depth)], [half, half, half]);
    const before = saveOf(driven);
    const hulls = hullsOf(driven);
    expect(driven.port.reshape(1, openSaloon().vehicle)).toBe('inTheWay');
    expect(saveOf(driven)).toEqual(before);
    expect(hullsOf(driven)).toEqual(hulls);

    things.clear();
    things.stand([tip.x, tip.y, tip.z + out * (half + depth)], [half, half, half]);
    reshape(driven, openSaloon());
    driven.port.release();
  });

  it('is let shut a door off a thing that appeared through it', () => {
    const probe = parkedOnFlat(openSaloon());
    const tip = doorPoints(probe).toSorted((a, b) => a.x - b.x)[0]!;
    probe.port.release();
    const things = standingThings();
    const driven = parkedOnFlat(openSaloon(), things.source);
    things.stand([tip.x, tip.y, tip.z], [0.06, 0.06, 0.06]);
    driven.step({});
    expect(saveOf(driven).port.obstacles.map(({ wall }) => wall !== null)).toEqual([true]);
    reshape(driven, shutSaloon());
    driven.step({});
    expect(saveOf(driven).port.obstacles.map(({ wall }) => wall !== null)).toEqual([false]);
    driven.port.release();
  });

  it('is not let open a door into the wall kept up for what another part of the car cuts', () => {
    const shut = parkedOnFlat(shutSaloon());
    const [shutDoor, body] = [doorPoints(shut), worldPoints(shut, shut.step({}).pose)];
    shut.port.release();
    const [x, y, z] = whereDoorOpens();
    // The door's side of the car, and a way along it behind the door.
    const side = Math.sign(z - shutDoor[0]!.z);
    const flank = Math.max(...body.map((point) => point.z * side)) * side;
    const behind = Math.min(...shutDoor.map((point) => point.x), x) - 0.8;

    const things = standingThings();
    const driven = parkedOnFlat(shutSaloon(), things.source);
    things.stand([behind, y, flank + side * 0.1], [0.2, 0.4, 0.25]);
    driven.step({});
    expect(saveOf(driven).port.obstacles.map(({ wall }) => wall !== null)).toEqual([true]);
    const before = saveOf(driven);
    expect(driven.port.reshape(1, openSaloon().vehicle)).toBe('inTheWay');
    expect(saveOf(driven)).toEqual(before);
    driven.port.release();
  });
});

describe('what only a ramp, or only the hull it drives with, puts in a new doorway', () => {
  it('refuses a moving car the doorway a slope alone stands in', () => {
    // A one-block step just past where the door swings to: only the slope that eases it reaches under the door.
    let raised = false;
    const ground = sourceOf((_x, z) => GROUND_BLOCK + (raised && z >= 4 ? 1 : 0));
    const driven = parkedOnFlat(shutSaloon(), undefined, ground);
    raised = true;
    const before = saveOf(driven);
    expect(driven.port.reshape(1, openSaloon().vehicle)).toBe('inTheWay');
    expect(saveOf(driven)).toEqual(before);
    driven.port.release();
  });

  it('refuses a moving car a doorway whose hull fills a hollow that the swinging pieces clear', () => {
    const things = standingThings();
    const driven = parkedOnFlat(shutSaloon(), things.source);
    const rest = driven.step({}).pose;
    const { inventory, vehicleId } = carriedTo(rest);
    const sweep = vehiclePartSweep(registry, inventory.vehicles, scale.blockSize, { vehicleId, fittingId: DOOR });
    reshape(driven, openSaloon());
    const points = doorPoints(driven);
    reshape(driven, shutSaloon());
    const along = (axis: 'x' | 'y' | 'z') => {
      const values = points.map((point) => point[axis]);
      const [low, high] = [Math.min(...values), Math.max(...values)];
      return Array.from({ length: Math.ceil((high - low) / 0.06) }, (_, step) => low + 0.02 + step * 0.06);
    };
    const half: Vec3 = [0.01, 0.01, 0.01];
    const refusedThere = (centre: Vec3): boolean => {
      const box = {
        min: centre.map((value) => value - 0.01) as Vec3,
        max: centre.map((value) => value + 0.01) as Vec3,
      };
      if (!sweep.passes([convexPiece(boxSource(box))], true)) {
        return false;
      }
      things.stand(centre, half);
      const refused = driven.port.reshape(1, openSaloon().vehicle) === 'inTheWay';
      if (!refused) {
        reshape(driven, shutSaloon());
        things.clear();
      }
      return refused;
    };
    const spots = along('y').flatMap((y) => along('x').flatMap((x) => along('z').map((z): Vec3 => [x, y, z])));
    expect(spots.find(refusedThere), 'a spot the pieces pass and the hull fills').toBeDefined();
    driven.port.release();
  });
});

describe('a moving car given the shape of another doorway', () => {
  it('meets with the new door what the shut car passes, on the first step too', () => {
    const [passing, opened] = [settled(shutSaloon()), settled(shutSaloon())];
    throwAt(passing, AT_POST);
    throwAt(opened, AT_POST);
    reshape(opened, openSaloon());
    const [clear, caught] = [passing.step(), opened.step()];
    expect(caught.pose.position.x).toBeLessThan(clear.pose.position.x - 0.05);
    const [on, held] = [passing.run(5), opened.run(5)];
    expect(held.velocity.x).toBeLessThan(on.velocity.x * 0.75);
    passing.port.release();
    opened.port.release();
  });

  it('lets go of what only the door it takes back was touching', () => {
    const driven = heldAtPost();
    expect(contactsOfDoor(driven)).toBeGreaterThan(0);
    const before = driven.step({ throttle: 1 });
    reshape(driven, shutSaloon());
    const after = driven.step({ throttle: 1 });
    expect(contactsOfDoor(driven)).toBe(0);
    expect(after.velocity.x).toBeGreaterThan(before.velocity.x);
    expect(driven.run(seconds(1), { throttle: 1 }).pose.position.x).toBeGreaterThan(before.pose.position.x + 1);
    driven.port.release();
  });

  it('keeps its body, motion, colliders and contact history, and holds the new hulls', () => {
    const made = parkedOnFlat(openSaloon());
    const driven = parkedOnFlat(shutSaloon());
    driven.run(seconds(1), TURNING);
    const factsOf = () => {
      const body = bodyOf(driven);
      const { colliders, contact, bearing, body: handle } = driven.port.snapshot() as RapierPortState;
      return {
        handle,
        colliders,
        contact,
        bearing,
        mass: body.mass(),
        position: body.translation(),
        rotation: body.rotation(),
        velocity: body.linvel(),
        turning: body.angvel(),
      };
    };
    const before = factsOf();
    reshape(driven, openSaloon());
    expect(factsOf()).toEqual(before);
    expect(hullsOf(driven)).toEqual(hullsOf(made));
    made.port.release();
    driven.port.release();
  });

  it.each(
    CONTACT_MODEL_NAMES.flatMap(
      (model) =>
        [
          [model, 'opening onto', shutSaloon, openSaloon],
          [model, 'shutting off', openSaloon, shutSaloon],
        ] as const,
    ),
  )('under the %s model goes on from a save taken as soon as a door is %s a post', (model, way, from, to) => {
    const original = way === 'opening onto' ? settled(from(), model) : heldAtPost(model);
    if (way === 'opening onto') {
      throwAt(original, AT_POST);
    }
    const unchanged = hullsOf(original);
    reshape(original, to());
    const saved = saveOf(original);
    const changed = hullsOf(original);
    expect(changed).not.toEqual(unchanged);
    const expected = Array.from({ length: seconds(1) }, () => factsAfter(original, { throttle: 1 }));

    // A load activates the fitting as it was saved, which is the doorway's new side.
    const restored = driveCar(to(), postBeside(), { registry, contactModel: model, from: saved.powertrain });
    restored.port.restore(saved.port);
    expect(hullsOf(restored)).toEqual(changed);
    expect(Array.from({ length: seconds(1) }, () => factsAfter(restored, { throttle: 1 }))).toEqual(expected);
    expect(restored.port.world()!.takeSnapshot()).toEqual(original.port.world()!.takeSnapshot());
    expect(restored.port.envelopes()).toEqual(original.port.envelopes());

    const both = [original, restored] as const;
    expect(both.map((driven) => driven.port.reshape(1, from().vehicle))).toEqual([undefined, undefined]);
    expect(hullsOf(original)).toEqual(unchanged);
    expect(hullsOf(restored)).toEqual(unchanged);
    expect(factsAfter(restored, { throttle: 1 })).toEqual(factsAfter(original, { throttle: 1 }));
    original.port.release();
    restored.port.release();
  });

  it('is refused a hull the solver cannot make', () => {
    const line = [
      [0, 0, 0],
      [1, 0, 0],
      [2, 0, 0],
      [3, 0, 0],
    ] as const;
    expect(carHull(api, { fittingId: 'f', part: 'p', points: line })).toBeUndefined();
  });
});

const fixture = fixtureHatch(1200);
/** A save is looked for no longer than this. */
const SEARCH_STEPS = 600;

/** Runs `drive` up to the step its save is taken before. */
const upToSave = (drive: Drive, contactModel: ContactModelName) => {
  const ground = editableGround(drive.ground);
  const car = drive.car?.() ?? fixture;
  const driven = driveCar(car, ground.source, { contactModel });
  let last: MotionStep | undefined;
  for (let tick = 0; tick < SEARCH_STEPS; tick++) {
    drive.act?.(tick, ground);
    if (last && drive.saveAt({ tick, driven, last, ground })) {
      return { ground, driven, savedAt: tick };
    }
    last = driven.step(drive.input(tick, car));
  }
  throw new Error('The drive never reached the moment it saves at');
};

/** The steps of `drive` from `savedAt` on, and the voxel cells it ends with. */
const goOn = (drive: Drive, driven: Driven, ground: ReturnType<typeof editableGround>, savedAt: number) => {
  const steps = Array.from({ length: drive.compareSteps }, (_, done) => {
    if (done > 0) {
      drive.act?.(savedAt + done, ground);
    }
    return factsAfter(driven, drive.input(savedAt + done, driven.car));
  });
  return { steps, voxelCellsAtEnd: voxelCells(driven) };
};

describe.each(CONTACT_MODEL_NAMES)('a drive under the %s model, restored into a fresh world', (contactModel) => {
  it.each(Object.keys(DRIVES) as DriveName[])('goes on bit for bit, saved during %s', (name) => {
    const drive: Drive = DRIVES[name];
    const original = upToSave(drive, contactModel);
    const saved = saveOf(original.driven);
    const atSave = keptBy(original.driven);
    const expected = goOn(drive, original.driven, original.ground, original.savedAt);
    original.driven.port.release();

    // The ground as it stood at the save, on its own source so that the restored port has its own watch of it.
    const ground = editableGround(drive.ground);
    for (let tick = 0; tick <= original.savedAt; tick++) {
      drive.act?.(tick, ground);
    }
    const restored = driveCar(original.driven.car, ground.source, { contactModel, from: saved.powertrain });
    restored.port.restore(saved.port);
    // Before the first step, which would write over a field the restore had left out.
    expect(keptBy(restored)).toEqual(atSave);
    expect(goOn(drive, restored, ground, original.savedAt)).toEqual(expected);
    restored.port.release();
  });
});

describe('a door the solver brought to rest against a wall', () => {
  it('can still be shut, parked or under way', () => {
    // The car turned so its open door is what it leads with, and sent sideways onto the wall until the door meets it.
    const centreZ = (of: Driven, points: Vector3[]) =>
      points.reduce((sum, point) => sum + point.z, 0) / points.length - bodyOf(of).translation().z;
    const probe = parkedOnFlat(openSaloon());
    const side = Math.sign(centreZ(probe, doorPoints(probe)));
    probe.port.release();
    const car = openSaloon();
    const parked = poseOfPlacement(car.placement).rotation;
    const rotation = yawed(side > 0 ? 0 : Math.PI).multiply(new Quaternion(parked.x, parked.y, parked.z, parked.w));
    const pose = againstWall(registry, car, { axis: 'z', overlap: -0.02, rotation });
    const driven = driveCar(car, walled('z'), { registry, pose });
    throwAt(driven, { x: 0, y: 0, z: 1 });
    const rest = driven.run(seconds(3)).pose;
    expect(contactsOfDoor(driven), 'the open door is on the wall').toBeGreaterThan(0);

    // The same car where the solver left it, judged as the game judges a shut: the ground and the wall as cells.
    const { inventory, player, vehicleId } = carriedTo(rest, { open: true });
    inventory.canReachVehicle = () => true;
    const verdict = judgeVehiclePart(
      {
        inventory,
        blockSize: scale.blockSize,
        solid: (_x, y, z) => y <= (z >= WALL ? GROUND_BLOCK + 12 : GROUND_BLOCK),
        slope: () => undefined,
        standingPieces: () => [],
        seatClosures: () => undefined,
        player: () => player.body,
        others: () => [],
      },
      vehicleId,
      DOOR,
    );
    expect(verdict.ok, verdict.ok ? '' : verdict.reason).toBe(true);
    reshape(driven, shutSaloon());
    driven.port.release();
  });
});
