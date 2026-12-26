/**
 * The production port among furniture, doors and builds at rest: a moving car is stopped by them, takes in what changes
 * about them, and a save of a drive against them goes on as it would have.
 */

import {
  type BodyPose,
  type ObstacleShape,
  type ObstacleSource,
  REVERSE_GEAR,
  type VehicleObstacle,
} from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { meetingAnything, membershipsOf, WALL_GROUPS } from '../src/vehicleMotion/collisionGroups.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { SavedObstacle } from '../src/vehicleMotion/obstacleColliders.ts';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { scale } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { FLOOR, obstacleScene } from './vehicleObstacleSupport.ts';
import {
  bodyOf,
  type Driven,
  driveCar,
  flat,
  furthest,
  loadSolver,
  movedSpeed,
  poseOfPlacement,
  throwAt,
  worldPoints,
  yawed,
} from './vehicleRapierSupport.ts';
import { GROUND_BLOCK, parkedCars, sourceOf, vehicleTrackRegistry } from './vehicleTestSupport.ts';

const registry = vehicleTrackRegistry();
type Scene = ReturnType<typeof obstacleScene>;

/** The block column the near face of each row stands on. */
const FACE_BLOCK = 40;
const FACE = FACE_BLOCK * scale.blockSize;

const seconds = (value: number): number => Math.round(value / STEP_SECONDS);

/**
 * `car`'s parked pose, which heads it along +x, turned further by `yaw` and put where its furthest corner is `gap`
 * metres short of the face.
 */
const facing = (scene: Scene, yaw: number, gap: number) => {
  const turn = yawed(scene.car.placement.yaw + yaw);
  const parked = poseOfPlacement(scene.car.placement);
  const turned = {
    position: { ...parked.position, z: 0 },
    rotation: { x: turn.x, y: turn.y, z: turn.z, w: turn.w },
  };
  const probe = driveCar(scene.car, flat(), { registry, pose: turned });
  const reach = furthest(probe, turned, 'x') - turned.position.x;
  probe.port.release();
  return { ...turned, position: { ...turned.position, x: FACE - gap - reach } };
};

/** Rows across the way of the car, each leaving no gap a car fits through. */
const rows = {
  barricades: (scene: Scene) => {
    for (let z = -10; z < 10; z += 2) {
      scene.add('camp_sandbag_barricade', [FACE_BLOCK, FLOOR, z]);
    }
  },
  'shut gates': (scene: Scene) => {
    for (let z = -12; z < 12; z += 6) {
      scene.add('camp_gate_leaf', [FACE_BLOCK, FLOOR, z], 'w');
    }
  },
  'parked cars': (scene: Scene) => parkedRow(scene, false),
  'passable cars': (scene: Scene) => parkedRow(scene, true),
} as const;

/** The corners of a build's envelopes in the world. */
const cornersOf = (shapes: readonly ObstacleShape[]): Vec3[] =>
  shapes.flatMap((shape) => {
    if (shape.kind !== 'hull') {
      return [];
    }
    const { position, rotation } = shape.pose;
    return shape.points.map((point) => {
      const at = new Vector3(...point).applyQuaternion(new Quaternion(rotation.x, rotation.y, rotation.z, rotation.w));
      return [at.x + position.x, at.y + position.y, at.z + position.z] as Vec3;
    });
  });

/** A second saloon turned as `turn`: where its corners lie about its origin, and what leaves it in the scene. */
const secondSaloon = (scene: Scene, turn: Quaternion) => {
  const rotation = { x: turn.x, y: turn.y, z: turn.z, w: turn.w };
  const { y } = poseOfPlacement(scene.car.placement).position;
  const measure = obstacleScene(registry);
  const probe = measure.leave('saloon', { position: { x: 0, y, z: 0 }, rotation });
  const corners = cornersOf(measure.standing().find(({ key }) => key === `build:${probe}`)!.shapes);
  return {
    y,
    corners,
    leave: (position: { x: number; y: number; z: number }, { passable = false } = {}) =>
      scene.leave('saloon', { position, rotation }, { passable }),
  };
};

const least = (corners: readonly Vec3[], axis: number): number => Math.min(...corners.map((corner) => corner[axis]!));

/**
 * A saloon side on to the way, rolled about its own length by `roll`: what leaves one with its nearest corner on the
 * face, and how long it lies across.
 */
const sideOn = (scene: Scene, roll = 0) => {
  // Unturned, a saloon heads along +z.
  const saloon = secondSaloon(scene, yawed(0).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), roll)));
  const { corners } = saloon;
  // Rolled off its wheels, it lies on the ground.
  const y = roll === 0 ? saloon.y : saloon.y + FLOOR * scale.blockSize - least(corners, 1);
  return {
    length: Math.max(...corners.map(([, , z]) => z)) - least(corners, 2),
    leave: (z: number, { passable = false } = {}) => saloon.leave({ x: FACE - least(corners, 0), y, z }, { passable }),
  };
};

/** Saloons side on to the way, nose to tail across it. */
const parkedRow = (scene: Scene, passable: boolean): void => {
  const saloon = sideOn(scene);
  for (const at of [-1.5, -0.5, 0.5]) {
    saloon.leave(at * (saloon.length + 0.05), { passable });
  }
};

/** Runs `driven` for `steps`, returning how far past the face its furthest corner came and the last step. */
const past = (driven: Driven, steps: number) => {
  let depth = Number.NEGATIVE_INFINITY;
  let last = driven.step();
  for (let tick = 1; tick < steps; tick++) {
    last = driven.step();
    depth = Math.max(depth, furthest(driven, last.pose, 'x') - FACE);
  }
  return { depth, last };
};

beforeAll(async () => void (await loadSolver()));

describe('a car meeting what stands', () => {
  const yaws = [0, Math.PI / 6, Math.PI / 4, -Math.PI / 3, Math.PI / 2, Math.PI];

  it.each(Object.keys(rows) as (keyof typeof rows)[])('is stopped at speed by %s at any yaw', (kind) => {
    const scene = obstacleScene(registry);
    rows[kind](scene);
    // A parked car is no plane: a corner may come between its wheels, though never near its far side.
    const flush = kind === 'barricades' || kind === 'shut gates';
    for (const yaw of yaws) {
      const driven = scene.drive(facing(scene, yaw, 1));
      driven.step();
      throwAt(driven, { x: 10, y: 0, z: 0 });
      expect.soft(driven.step().velocity.x, `${kind} ${yaw}`).toBeGreaterThan(8);
      const { depth, last } = past(driven, seconds(2));
      expect.soft(depth, `${kind} ${yaw}`).toBeLessThan(flush ? 0.05 : 1);
      // The car got there, so it was stopped rather than short of it.
      expect.soft(depth, `${kind} ${yaw}`).toBeGreaterThan(-0.1);
      expect.soft(last.velocity.x, `${kind} ${yaw}`).toBeLessThan(1);
      driven.port.release();
    }
  });

  it('goes on once what it pushes against is removed', () => {
    const scene = obstacleScene(registry);
    rows.barricades(scene);
    const driven = scene.drive(facing(scene, 0, 0.5));
    const held = driven.run(seconds(3), { throttle: 1 });
    expect(furthest(driven, held.pose, 'x')).toBeLessThan(FACE + 0.05);
    expect(furthest(driven, held.pose, 'x')).toBeGreaterThan(FACE - 0.05);

    for (const entity of [...scene.entities.near([FACE_BLOCK, 0, -20], [FACE_BLOCK + 1, FLOOR + 4, 20])]) {
      scene.entities.remove(entity);
    }
    // An engine that pushing has stalled needs the starter again.
    if (held.reading?.stopped) {
      driven.run(seconds(1), { starter: true });
    }
    const freed = driven.run(seconds(3), { throttle: 1 });
    expect(furthest(driven, freed.pose, 'x')).toBeGreaterThan(FACE + 1);
    expect(driven.port.obstacleCounts()!.colliders).toBe(0);
    driven.port.release();
  });

  it('is not lifted by a fixture under a wheel, as it is by a build', () => {
    const scene = obstacleScene(registry);
    const rest = scene.drive();
    const stood = rest.run(seconds(2));
    rest.port.release();
    const under = (build: boolean): ObstacleSource => ({
      changed: () => false,
      near: () => ({
        obstacles: [
          {
            key: 'low',
            signature: 'low',
            build,
            shapes: [
              {
                kind: 'box',
                centre: [stood.pose.position.x, FLOOR * scale.blockSize + 0.05, stood.pose.position.z],
                half: [6, 0.05, 6],
                yaw: 0,
              },
            ],
          },
        ],
        examined: 0,
      }),
    });
    const heights = [false, true].map((build) => {
      const driven = driveCar(scene.car, flat(), { registry, pose: stood.pose, obstacles: under(build) });
      const { y } = driven.run(seconds(2)).pose.position;
      driven.port.release();
      return y - stood.pose.position.y;
    });
    expect(Math.abs(heights[0]!)).toBeLessThan(0.01);
    expect(heights[1]).toBeGreaterThan(0.05);
  });
});

/** How far into a car's furthest corner a thing is put: the overlap a car at rest is eased out of gently. */
const OVERLAP = 0.3;

type Thing = 'gate' | 'door' | 'parked car' | 'corner of a parked car';

/** A second saloon turned so that one corner of it comes `OVERLAP` into the side of `driven`'s car at `pose`. */
const cornerIntoSide = (scene: Scene, driven: Driven, pose: BodyPose) => {
  const saloon = secondSaloon(scene, yawed(Math.PI / 4));
  const corner = saloon.corners.reduce((best, each) => (each[2] < best[2] ? each : best));
  const tip = Math.max(...worldPoints(driven, pose).map((point) => point.z)) - OVERLAP;
  const at = { x: pose.position.x - corner[0], y: saloon.y, z: tip - corner[2] };
  return { tip, leave: () => void saloon.leave(at) };
};

/**
 * A thing to be put `OVERLAP` into a car turned by `yaw`, standing `z` metres along the face: a wide box, a narrow one
 * or a build, lying as `roll` says, or a build turned so that one corner of it comes at the car's side. `beyond` is how
 * far past the thing's side of the way a car at `pose` has got: its furthest corner past a gate, which leaves no way
 * round, and otherwise its middle, which may stand beside a narrow or uneven thing's face.
 */
const through = (thing: Thing, { blueprint = 'saloon', yaw = 0, z = 0, roll = 0, overlap = OVERLAP } = {}) => {
  const scene = obstacleScene(registry, blueprint);
  const flush = facing(scene, yaw, -overlap);
  const pose = { ...flush, position: { ...flush.position, z } };
  const short = (_: Driven, at: BodyPose) => at.position.x - FACE;
  if (thing === 'corner of a parked car') {
    const probe = driveCar(scene.car, flat(), { registry, pose });
    const corner = cornerIntoSide(scene, probe, pose);
    probe.port.release();
    return {
      scene,
      pose,
      shut: () => void corner.leave(),
      beyond: (_: Driven, at: BodyPose) => at.position.z - corner.tip,
    };
  }
  const put = {
    gate: () => scene.add('camp_gate_leaf', [FACE_BLOCK, FLOOR, -3], 'w'),
    door: () => scene.add('wood_door', [FACE_BLOCK, FLOOR, -1], 'w'),
    'parked car': () => sideOn(scene, roll).leave(0),
  }[thing];
  return {
    scene,
    pose,
    shut: () => void put(),
    beyond: thing === 'gate' ? (driven: Driven, at: BodyPose) => furthest(driven, at, 'x') - 0.02 - FACE : short,
  };
};

/** The obstacles held, and whether the car is being eased out of any of them. */
const obstaclesOf = (driven: Driven) => (driven.port.snapshot() as RapierPortState).obstacles;

/**
 * What the solver holds for the obstacles: how many walls, and for each obstacle how many of its colliders there are and
 * how many of those meet things.
 */
const solid = (driven: Driven) => {
  const world = driven.port.world()!;
  let walls = 0;
  world.forEachCollider((collider) => {
    walls += membershipsOf(collider.collisionGroups()) === membershipsOf(WALL_GROUPS) ? 1 : 0;
  });
  return {
    walls,
    obstacles: obstaclesOf(driven).map(({ key, colliders }) => ({
      key,
      colliders: colliders.length,
      meeting: colliders.filter((handle) => {
        const groups = world.getCollider(handle).collisionGroups();
        return meetingAnything(groups) === groups;
      }).length,
    })),
  };
};

/** `solid` when everything that stands is held, each shape meeting things, and no wall is left. */
const asItStands = (scene: Scene) => ({
  walls: 0,
  obstacles: scene.standing().map(({ key, shapes }) => ({ key, colliders: shapes.length, meeting: shapes.length })),
});

/** The fastest the solver moves `driven` over `steps` from where it rests at `from`, and where it is left. */
const easing = (driven: Driven, from: BodyPose, steps: number) => {
  let peak = 0;
  let last = from;
  for (let tick = 0; tick < steps; tick++) {
    const { pose } = driven.step();
    peak = Math.max(peak, movedSpeed(last, pose));
    last = pose;
  }
  return { peak, last };
};

describe('a thing that appears through a car at rest', () => {
  it.each<[Thing, string, { yaw?: number; z?: number; roll?: number }]>([
    // These two were thrown out of the far side of a gate no deeper than it is drawn solid.
    ['gate', 'pickup', {}],
    ['gate', 'classic_4x4', {}],
    ['gate', 'saloon', {}],
    ['gate', 'saloon', { yaw: Math.PI / 6 }],
    // A box narrower than the car has ends within its reach.
    ['door', 'saloon', {}],
    ['door', 'saloon', { yaw: -Math.PI / 2, z: 1.2 }],
    ['door', 'saloon', { yaw: Math.PI }],
    ['parked car', 'saloon', {}],
    ['parked car', 'saloon', { yaw: Math.PI / 4 }],
    ['parked car', 'saloon', { yaw: Math.PI / 2 }],
    // Lying on either side or on its roof, another of its own axes is the upright one.
    ['parked car', 'saloon', { roll: Math.PI / 2 }],
    ['parked car', 'saloon', { roll: -Math.PI / 2 }],
    ['parked car', 'saloon', { roll: Math.PI }],
    // Leaving by the wall, it would meet parts of this one that it did not cut at first.
    ['parked car', 'pickup', { roll: Math.PI }],
    ['corner of a parked car', 'saloon', {}],
  ])('%s: eases %s out on its own side, lying %o', (thing, blueprint, lying) => {
    const { scene, pose, shut, beyond } = through(thing, { blueprint, ...lying });
    const driven = scene.drive(pose);
    const rest = driven.run(seconds(2), { brake: 1 }).pose;
    shut();
    const first = easing(driven, rest, 1);
    expect(obstaclesOf(driven).filter(({ wall }) => wall !== null)).toHaveLength(1);
    const { peak, last } = easing(driven, first.last, seconds(4));
    expect(Math.max(first.peak, peak)).toBeGreaterThan(0);
    expect(Math.max(first.peak, peak)).toBeLessThanOrEqual(0.5);
    expect(beyond(driven, last)).toBeLessThan(0);
    // Nothing of the car cuts it any more.
    expect(solid(driven)).toEqual(asItStands(scene));
    expect(asItStands(scene).obstacles).toHaveLength(1);
    driven.port.release();
  });

  // Turned so far, the car's corner is at the end of the gate.
  it.each([0.1, 0.3])('leaves a car at the end of a gate, %f into it, gently and free of it', (overlap) => {
    const { scene, pose, shut } = through('gate', { yaw: -Math.PI / 3, overlap });
    const driven = scene.drive(pose);
    const rest = driven.run(seconds(2), { brake: 1 }).pose;
    shut();
    const first = easing(driven, rest, 1);
    expect(obstaclesOf(driven).filter(({ wall }) => wall !== null)).toHaveLength(1);
    const { peak, last } = easing(driven, first.last, seconds(4));
    expect(Math.max(first.peak, peak)).toBeLessThanOrEqual(0.5);
    expect(last.position.x).toBeLessThan(FACE);
    expect(solid(driven)).toEqual(asItStands(scene));
    expect(asItStands(scene).obstacles).toHaveLength(1);
    driven.port.release();
  });

  /** How far the open leaf of a safe comes into the side of the car it is opened beside. */
  const into = 0.2;

  /**
   * The saloon at rest heading along +x, its front short of a safe and its side where the leaf swings to. A safe's body
   * reaches well past its open leaf, but stands ahead of the car, not beside it.
   */
  const besideSafe = () => {
    const scene = obstacleScene(registry);
    const safe = scene.add('camp_hq_safe', [FACE_BLOCK, FLOOR, -1], 'w');
    const origin = facing(scene, 0, 0);
    const probe = driveCar(scene.car, flat(), { registry, pose: origin });
    const corners = worldPoints(probe, origin).map((point) => point.sub(origin.position as Vector3));
    probe.port.release();
    const position = {
      ...origin.position,
      x: FACE - 0.1 - Math.max(...corners.map(({ x }) => x)),
      z: -1 * scale.blockSize - into - Math.min(...corners.map(({ z }) => z)),
    };
    const driven = scene.drive({ ...origin, position });
    const rest = driven.run(seconds(2), { brake: 1 }).pose;
    return { scene, driven, rest, open: () => void scene.entities.setOpen(safe, true) };
  };

  it('is not pushed as far as the frame reaches by a leaf swung into its side', () => {
    const { scene, driven, rest, open } = besideSafe();
    open();
    const first = easing(driven, rest, 1);
    expect(obstaclesOf(driven).filter(({ wall }) => wall !== null)).toHaveLength(1);
    const { peak, last } = easing(driven, first.last, seconds(4));
    expect(Math.max(first.peak, peak)).toBeLessThanOrEqual(0.5);
    expect(solid(driven)).toEqual(asItStands(scene));
    const across = last.position.z - rest.position.z;
    expect(across).toBeGreaterThan(0);
    expect(Math.hypot(across, last.position.x - rest.position.x)).toBeLessThan(into + 0.05);
    driven.port.release();
  });

  it('is stopped by what it drives into along the wall', () => {
    const { scene, driven, open } = besideSafe();
    open();
    driven.step();
    expect(obstaclesOf(driven).filter(({ wall }) => wall !== null)).toHaveLength(1);
    throwAt(driven, { x: 3, y: 0, z: 0 });
    const { depth } = past(driven, seconds(4));
    expect(depth).toBeLessThan(0.05);
    // It got there, so it was stopped rather than short of it.
    expect(depth).toBeGreaterThan(-0.05);
    expect(solid(driven)).toEqual(asItStands(scene));
    driven.port.release();
  });

  // Every way out is then as much on the thing's side as on the other, so none is on the car's.
  it('finds a way out of what lies exactly over the car’s middle', () => {
    const scene = obstacleScene(registry);
    let box: VehicleObstacle | undefined;
    let changed = false;
    const obstacles: ObstacleSource = {
      changed: () => changed,
      near: () => ({ obstacles: box ? [box] : [], examined: 0 }),
    };
    const parked = poseOfPlacement(scene.car.placement);
    const driven = driveCar(scene.car, flat(), {
      registry,
      obstacles,
      pose: { ...parked, position: { ...parked.position, x: 3, z: 3 } },
    });
    const rest = driven.run(seconds(2), { brake: 1 }).pose;
    const { x, y, z } = bodyOf(driven).worldCom();
    const half = 0.25;
    // To the last bit, or some way out would be on the car's side after all.
    expect([(x - half + (x + half)) / 2, (z - half + (z + half)) / 2]).toEqual([x, z]);
    const shapes = [{ kind: 'box', centre: [x, y, z], half: [half, half, half], yaw: 0 }] as const;
    box = { key: 'box', signature: 'box', build: false, shapes };
    changed = true;
    const first = easing(driven, rest, 1);
    changed = false;
    expect(obstaclesOf(driven)[0]!.wall).not.toBeNull();
    easing(driven, first.last, seconds(8));
    expect(solid(driven)).toEqual({ walls: 0, obstacles: [{ key: 'box', colliders: 1, meeting: 1 }] });
    driven.port.release();
  });

  it('eases out a car that then starts, which drives away from it', () => {
    const { scene, pose, shut } = through('gate');
    shut();
    const driven = scene.drive(pose);
    const { peak, last } = easing(driven, pose, seconds(4));
    expect(peak).toBeLessThanOrEqual(0.5);
    expect(furthest(driven, last, 'x')).toBeLessThan(FACE + 0.02);
    driven.step({ shift: REVERSE_GEAR });
    const gone = driven.run(seconds(3), { throttle: 1 });
    expect(gone.pose.position.x).toBeLessThan(last.position.x - 1);
    driven.port.release();
  });
});

sweepGroup('a gate shut into every build', () => {
  it('eases it out on its own side', () => {
    let tried = 0;
    for (const { blueprint, model } of parkedCars(registry)) {
      if (model.wheels.length < 3) {
        continue;
      }
      const { scene, pose, shut, beyond } = through('gate', { blueprint });
      const driven = scene.drive(pose);
      const rest = driven.run(seconds(2), { brake: 1 }).pose;
      shut();
      const first = easing(driven, rest, 1);
      expect.soft(obstaclesOf(driven).filter(({ wall }) => wall !== null).length, blueprint).toBe(1);
      const { peak, last } = easing(driven, first.last, seconds(4));
      expect.soft(Math.max(first.peak, peak), blueprint).toBeLessThanOrEqual(0.5);
      expect.soft(beyond(driven, last), blueprint).toBeLessThan(0);
      driven.port.release();
      tried += 1;
    }
    expect(tried).toBeGreaterThan(0);
  });
});

/** Everything a save of the car holds, as it comes back out of a file. */
const saveOf = (driven: Driven) =>
  JSON.parse(JSON.stringify({ port: driven.port.snapshot(), powertrain: driven.powertrain!.state() })) as {
    port: RapierPortState;
    powertrain: NonNullable<Driven['powertrain']> extends { state: () => infer State } ? State : never;
  };

const trace = (driven: Driven, steps: number) =>
  Array.from({ length: steps }, () => {
    const { wheels: _drawn, ...step } = driven.step();
    return step;
  });

/** A car saved while being eased out of a thing that appeared through it. */
const savedAgainst = (thing: Thing, source = flat()) => {
  const { scene, pose, shut } = through(thing);
  const driven = scene.drive(pose, source);
  driven.run(seconds(1));
  shut();
  driven.run(seconds(0.2));
  const saved = saveOf(driven);
  const restore = () => {
    const restored = driveCar(scene.car, source, {
      registry,
      pose,
      obstacles: scene.obstacles,
      from: saved.powertrain,
    });
    restored.port.restore(saved.port);
    return restored;
  };
  return { scene, driven, saved, restore };
};

describe('a drive saved against an obstacle', () => {
  it.each<Thing>(['gate', 'parked car'])('goes on as the one never saved, out of a %s', (thing) => {
    const { driven, saved, restore } = savedAgainst(thing);
    // Saved on its way out, with the wall still to be taken down.
    expect(saved.port.obstacles[0]!.wall).not.toBeNull();
    const expected = trace(driven, seconds(3));
    expect(obstaclesOf(driven)[0]!.wall).toBeNull();
    driven.port.release();
    const restored = restore();
    expect(restored.port.obstacleHandles()).toEqual(saved.port.obstacles.flatMap(({ colliders }) => colliders));
    expect(trace(restored, seconds(3))).toEqual(expected);
    restored.port.release();
  });

  it('takes in what changed between the load and the first step, through a save taken there', () => {
    const { scene, driven, restore } = savedAgainst('gate');
    driven.port.release();
    const loaded = restore();
    for (const entity of [...scene.entities.near([FACE_BLOCK, 0, -20], [FACE_BLOCK + 1, FLOOR + 6, 20])]) {
      scene.entities.remove(entity);
    }
    const between = saveOf(loaded);
    loaded.port.release();
    const again = driveCar(scene.car, flat(), { registry, obstacles: scene.obstacles, from: between.powertrain });
    again.port.restore(between.port);
    expect(again.port.obstacleCounts()!.obstacles).toBe(1);
    again.step();
    expect(again.port.obstacleCounts()!.obstacles).toBe(0);
    again.port.release();
  });

  it.each<Thing>(['gate', 'parked car'])(
    'goes on as the one never saved, into a %s that appears after the load',
    (thing) => {
      const { scene, pose, shut } = through(thing);
      const driven = scene.drive(pose);
      driven.run(seconds(1), { brake: 1 });
      const saved = saveOf(driven);
      shut();
      const traceFromTheWall = (car: Driven) => {
        const first = trace(car, 1);
        expect(obstaclesOf(car)[0]!.wall).not.toBeNull();
        return [...first, ...trace(car, seconds(3) - 1)];
      };
      const expected = traceFromTheWall(driven);
      driven.port.release();
      const restored = driveCar(scene.car, flat(), {
        registry,
        pose,
        obstacles: scene.obstacles,
        from: saved.powertrain,
      });
      restored.port.restore(saved.port);
      expect(traceFromTheWall(restored)).toEqual(expected);
      restored.port.release();
    },
  );

  /** The save with its one obstacle changed, keeping its wall and every collider the wall stands for. */
  type Damage = (port: RapierPortState, spare: number) => RapierPortState;
  const changed = (port: RapierPortState, change: Partial<SavedObstacle>): RapierPortState => ({
    ...port,
    obstacles: [{ ...port.obstacles[0]!, ...change }],
  });
  /** `port`'s obstacle naming `handle` in place of `spare`, a collider the wall does not stand for. */
  const naming = (port: RapierPortState, spare: number, handle: number): RapierPortState =>
    changed(port, { colliders: port.obstacles[0]!.colliders.map((own) => (own === spare ? handle : own)) });

  /** A save against a thing of which the wall stands for some colliders and not others, and one of each. */
  const savedAgainstPart = (source = flat()) => {
    const made = savedAgainst('parked car', source);
    const world = made.driven.port.world()!;
    const meets = (handle: number): boolean => {
      const groups = world.getCollider(handle).collisionGroups();
      return meetingAnything(groups) === groups;
    };
    const { colliders } = made.saved.port.obstacles[0]!;
    const spare = colliders.find(meets)!;
    const hidden = colliders.find((handle) => !meets(handle))!;
    made.driven.port.release();
    return { ...made, spare, hidden };
  };

  const refused = (damage: Damage, source = flat()): (() => void) => {
    const { scene, saved, spare, hidden } = savedAgainstPart(source);
    // Thrown outside what is returned, so that no refusal a case expects can be taken for it.
    if (spare === undefined || hidden === undefined) {
      throw new Error('The wall stands for all of the colliders or none');
    }
    const restored = driveCar(scene.car, source, { registry, obstacles: scene.obstacles });
    return () => {
      try {
        restored.port.restore(damage(saved.port, spare));
      } finally {
        restored.port.release();
      }
    };
  };

  it.each<[string, Damage]>([
    ['an obstacle that is not in the solver state', (port, spare) => naming(port, spare, 1_000_000 * Number.MIN_VALUE)],
    ['a collider twice', (port, spare) => naming(port, spare, port.obstacles[0]!.colliders.find((c) => c !== spare)!)],
    [
      'one of the car’s colliders for an obstacle’s, and that one for the car’s',
      (port, spare) => ({
        ...naming(port, spare, port.colliders[0]!),
        colliders: [spare, ...port.colliders.slice(1)],
      }),
    ],
    ['the ground’s collider for an obstacle’s', (port, spare) => naming(port, spare, port.terrain.voxels)],
    [
      'the ground’s collider and an obstacle’s, each for the other',
      (port, spare) => ({
        ...naming(port, spare, port.terrain.voxels),
        terrain: { ...port.terrain, voxels: spare },
      }),
    ],
    [
      'a handle that differs from a collider’s only in its high bits',
      (port, spare) => naming(port, spare, spare + 2 ** 32 * Number.MIN_VALUE),
    ],
    [
      'one obstacle twice',
      (port) => ({ ...port, obstacles: [port.obstacles[0]!, { ...port.obstacles[0]!, colliders: [], wall: null }] }),
    ],
    ['a wall for no collider', (port, spare) => changed(port, { colliders: [spare] })],
    ['a hidden collider and no wall', (port) => changed(port, { wall: null })],
  ])('is refused when it names %s', (_, damage) => {
    expect(refused(damage)).toThrow('does not hold what the save names');
  });

  it('is refused when it names a slope’s ground for the voxels’ and the voxels’ for the slope’s', () => {
    // A step up off to one side gives the ground a slope.
    const stepped = sourceOf((_, z) => (z > 16 ? GROUND_BLOCK + 1 : GROUND_BLOCK));
    const damage: Damage = (port) => {
      const piece = port.terrain.pieces.find(({ colliders }) => colliders.length > 0)!;
      const slope = piece.colliders[0]!;
      return {
        ...port,
        terrain: {
          ...port.terrain,
          voxels: slope,
          pieces: port.terrain.pieces.map((each) =>
            each === piece ? { ...each, colliders: [port.terrain.voxels] } : each,
          ),
        },
      };
    };
    expect(refused(damage, stepped)).toThrow('does not hold what the save names');
  });

  it.each<[string, object]>([
    ['no collider list', { colliders: 1 }],
    ['a wall that is no handle', { wall: 'wall' }],
  ])('is refused when an obstacle has %s', (_, entry) => {
    expect(refused((port) => changed(port, entry))).toThrow('does not hold the solver state');
  });
});

describe('the obstacles of a long street', () => {
  it('hold a parked car only once the moving one can come to it, in time to stop at it', () => {
    const scene = obstacleScene(registry);
    // Within the terrain window, further off than the car gets in one step.
    sideOn(scene).leave(0);
    const driven = scene.drive(facing(scene, 0, 8));
    driven.step();
    expect(driven.port.obstacleCounts()!.obstacles).toBe(0);
    throwAt(driven, { x: 30, y: 0, z: 0 });
    const { depth, last } = past(driven, seconds(2));
    expect(driven.port.obstacleCounts()!.obstacles).toBe(1);
    expect(depth).toBeGreaterThan(-0.1);
    expect(depth).toBeLessThan(1);
    expect(last.velocity.x).toBeLessThan(1);
    driven.port.release();
  });

  it('are only those round the car, found again only when its window or the world changes', () => {
    const scene = obstacleScene(registry);
    const total = 100;
    for (let each = 0; each < total; each++) {
      scene.add('camp_sandbag_barricade', [each * 8 - 16, FLOOR, 16]);
    }
    const driven = scene.drive();
    const body = bodyOf(driven);
    const from = body.translation();
    const along = (metres: number) => {
      // Off the edge of a tile, where a car at rest would not sway the window to and fro.
      body.setTranslation({ ...from, x: from.x + metres, z: from.z + 1.3 }, true);
      driven.step();
      return driven.port.obstacleCounts()!;
    };
    const held: number[] = [];
    for (let metres = 0; metres < total * 4; metres += 2) {
      const { colliders, examined } = along(metres);
      expect.soft(examined).toBeLessThan(total / 3);
      held.push(colliders);
    }
    expect(Math.max(...held)).toBeGreaterThan(0);
    expect(Math.max(...held)).toBeLessThan(total / 10);
    expect(driven.port.world()!.colliders.len()).toBeLessThan(total);

    bodyOf(driven).setLinvel({ x: 0, y: 0, z: 0 }, true);
    driven.run(seconds(3), { brake: 1 });
    const before = driven.port.obstacleCounts()!.queries;
    for (let step = 0; step < 60; step++) {
      driven.step({ brake: 1 });
    }
    expect(driven.port.obstacleCounts()!.queries).toBe(before);
    driven.port.release();
  });
});
