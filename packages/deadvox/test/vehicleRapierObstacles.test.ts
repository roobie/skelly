/**
 * The production port among furniture, doors and builds at rest: a moving car is stopped by them, takes in what changes
 * about them, and a save of a drive against them goes on as it would have.
 */

import { type ObstacleShape, type ObstacleSource, REVERSE_GEAR } from '@skelly/engine/vehicles';
import type { Vec3 } from '@skelly/engine/world';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import type { RapierPortState } from '../src/vehicleMotion/rapierPort.ts';
import { driveSpikeRegistry, parkedCars } from './driveSpikeSupport.ts';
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
  yawed,
} from './vehicleRapierSupport.ts';

const registry = driveSpikeRegistry();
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

/** Saloons side on to the way, nose to tail across it, the nearest corner of each on the face. */
const parkedRow = (scene: Scene, passable: boolean): void => {
  // Unturned, a saloon heads along +z.
  const turn = yawed(0);
  const rotation = { x: turn.x, y: turn.y, z: turn.z, w: turn.w };
  const { y } = poseOfPlacement(scene.car.placement).position;
  const measure = obstacleScene(registry);
  const probe = measure.leave('saloon', { position: { x: 0, y, z: 0 }, rotation });
  const own = cornersOf(
    measure.obstacles.near([-20, -5, -20], [20, 10, 20], 1).obstacles.find(({ key }) => key === `build:${probe}`)!
      .shapes,
  );
  const [minX, minZ] = [Math.min(...own.map(([x]) => x)), Math.min(...own.map(([, , z]) => z))];
  const length = Math.max(...own.map(([, , z]) => z)) - minZ;
  for (const at of [-1.5, -0.5, 0.5]) {
    scene.leave('saloon', { position: { x: FACE - minX, y, z: at * (length + 0.05) }, rotation }, { passable });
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

/** A shut gate across the car's nose, `overlap` metres into it. */
const gateThrough = (blueprint: string, overlap: number) => {
  const scene = obstacleScene(registry, blueprint);
  const pose = facing(scene, 0, -overlap);
  const shut = () => scene.add('camp_gate_leaf', [FACE_BLOCK, FLOOR, -3], 'w');
  return { scene, pose, shut };
};

/** The fastest the solver moves `driven` over `steps`, and where it is left. */
const easing = (driven: Driven, steps: number) => {
  let peak = 0;
  let last = driven.step();
  for (let tick = 1; tick < steps; tick++) {
    const next = driven.step();
    peak = Math.max(peak, movedSpeed(last.pose, next.pose));
    last = next;
  }
  return { peak, last };
};

describe('a gate shut into a car at rest', () => {
  // These two were thrown out of the far side of a gate no deeper than it is drawn solid.
  it.each(['pickup', 'classic_4x4', 'saloon'])('eases %s out on its own side', (blueprint) => {
    const { scene, pose, shut } = gateThrough(blueprint, 0.3);
    const driven = scene.drive(pose);
    const rest = driven.run(seconds(2), { brake: 1 });
    expect(furthest(driven, rest.pose, 'x')).toBeGreaterThan(FACE + 0.2);
    shut();
    const { peak, last } = easing(driven, seconds(4));
    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(0.5);
    expect(furthest(driven, last.pose, 'x')).toBeLessThan(FACE + 0.02);
    driven.port.release();
  });

  it('eases out a car that then starts, which drives away from it', () => {
    const { scene, pose, shut } = gateThrough('saloon', 0.3);
    shut();
    const driven = scene.drive(pose);
    const { peak, last } = easing(driven, seconds(4));
    expect(peak).toBeLessThanOrEqual(0.5);
    expect(furthest(driven, last.pose, 'x')).toBeLessThan(FACE + 0.02);
    driven.step({ shift: REVERSE_GEAR });
    const gone = driven.run(seconds(3), { throttle: 1 });
    expect(gone.pose.position.x).toBeLessThan(last.pose.position.x - 1);
    driven.port.release();
  });
});

sweepGroup('a gate shut into every build', () => {
  it('eases it out on its own side', () => {
    for (const { blueprint, model } of parkedCars(registry)) {
      if (model.wheels.length < 3) {
        continue;
      }
      const { scene, pose, shut } = gateThrough(blueprint, 0.3);
      const driven = scene.drive(pose);
      driven.run(seconds(2), { brake: 1 });
      shut();
      const { peak, last } = easing(driven, seconds(4));
      expect.soft(peak, blueprint).toBeLessThanOrEqual(0.5);
      expect.soft(furthest(driven, last.pose, 'x') - FACE, blueprint).toBeLessThan(0.02);
      driven.port.release();
    }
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

/** A car saved while being eased out of a gate shut into it, and what it then did. */
const savedAgainstGate = () => {
  const { scene, pose, shut } = gateThrough('saloon', 0.3);
  const driven = scene.drive(pose);
  driven.run(seconds(1));
  shut();
  driven.run(seconds(0.2));
  const saved = saveOf(driven);
  const restore = () => {
    const restored = driveCar(scene.car, flat(), {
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
  it('goes on as the one never saved', () => {
    const { driven, saved, restore } = savedAgainstGate();
    const expected = trace(driven, seconds(2));
    // It was still on its way out when saved.
    expect(expected.at(-1)!.pose.position.x).toBeLessThan(expected[0]!.pose.position.x);
    driven.port.release();
    const restored = restore();
    expect(restored.port.obstacleHandles()).toEqual(saved.port.obstacles.flatMap(({ colliders }) => colliders));
    expect(trace(restored, seconds(2))).toEqual(expected);
    restored.port.release();
  });

  it('takes in what changed between the load and the first step, through a save taken there', () => {
    const { scene, driven, restore } = savedAgainstGate();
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

  it('is refused when an obstacle it names is not in the solver state', () => {
    const { scene, driven, saved } = savedAgainstGate();
    driven.port.release();
    const restored = driveCar(scene.car, flat(), { registry, obstacles: scene.obstacles });
    const [first, ...others] = saved.port.obstacles;
    expect(() =>
      restored.port.restore({
        ...saved.port,
        obstacles: [{ ...first!, colliders: [1_000_000 * Number.MIN_VALUE] }, ...others],
      }),
    ).toThrow('does not hold what the save names');
    restored.port.release();
  });
});

describe('the obstacles of a long street', () => {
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
