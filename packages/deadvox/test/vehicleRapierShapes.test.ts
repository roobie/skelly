/**
 * The production port's shapes against the ground, on parked builds read from content: envelopes and solver settings
 * decide what an overlapped, crashing, overturned or short car does.
 */

import type { BodyPose, MotionStep, ObstacleSource, VehicleEnvelope, VehicleObstacle } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { createRapierPort } from '../src/vehicleMotion/rapierPort.ts';
import type { TerrainSource } from '../src/vehicleMotion/terrainSurfaces.ts';
import { scale } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';
import {
  againstWall,
  buildCar,
  type Driven,
  driveCar,
  flat,
  furthest,
  GROUND_TOP,
  loadSolver,
  movedSpeed,
  poseOfPlacement,
  throwAt,
  WALL,
  WALL_FACE,
  walled,
  worldPoints,
  yawed,
} from './vehicleRapierSupport.ts';
import {
  api,
  GRAVITY,
  GROUND_BLOCK,
  HARD,
  type ParkedCar,
  parkedCars,
  sourceOf,
  vehicleTrackRegistry,
} from './vehicleTestSupport.ts';

const registry = vehicleTrackRegistry();
const wheeled = () => parkedCars(registry).filter(({ model }) => model.wheels.length >= 3);

/** The lightest, the middle and the heaviest wheeled builds, and one on tracks. */
const shapes = (): ParkedCar[] => {
  const byMass = wheeled().sort((a, b) => a.model.massKg - b.model.massKg);
  const tracked = byMass.find(({ model }) => model.wheels.some(({ trackSide }) => trackSide !== undefined))!;
  return [byMass[0]!, byMass[Math.floor(byMass.length / 2)]!, byMass.at(-1)!, tracked];
};

/** How far the car gets past the wall on `axis` over `steps`, and the last step. */
const deepest = (driven: Driven, axis: 'x' | 'z', steps: number): { depth: number; last: MotionStep } => {
  let last = driven.step();
  let depth = furthest(driven, last.pose, axis) - WALL_FACE;
  for (let tick = 1; tick < steps; tick++) {
    last = driven.step();
    depth = Math.max(depth, furthest(driven, last.pose, axis) - WALL_FACE);
  }
  return { depth, last };
};

beforeAll(async () => void (await loadSolver()));

/**
 * Starts `car` at rest 30 cm into a wall: the fastest the solver moves it out, and where it is left, past the wall's face
 * and along the wall's axis.
 */
const easedOut = (car: ParkedCar) => {
  const pose = againstWall(registry, car, { axis: 'x', overlap: 0.3 });
  const driven = driveCar(car, walled('x'), { registry, pose });
  let peak = 0;
  let last = driven.step();
  for (let tick = 0; tick < 5 / STEP_SECONDS; tick++) {
    const next = driven.step();
    peak = Math.max(peak, movedSpeed(last.pose, next.pose));
    last = next;
  }
  const past = furthest(driven, last.pose, 'x') - WALL_FACE;
  driven.port.release();
  return { peak, past, moved: last.pose.position.x - pose.position.x };
};

const FLAT_SHAPE = /flat shape/;

describe('a build the solver cannot shape', () => {
  it('is refused, keeping no world of it', () => {
    let made = 0;
    let freed = 0;
    class World extends api.World {
      constructor(gravity: { x: number; y: number; z: number }) {
        super(gravity);
        made += 1;
      }
      override free(): void {
        freed += 1;
        super.free();
      }
    }
    const ColliderDesc = Object.assign(Object.create(api.ColliderDesc), { convexHull: () => null });
    const source = flat();
    // biome-ignore lint/style/useNamingConvention: these stand in for classes under Rapier's own names.
    const counted = { ...api, World, ColliderDesc };
    const port = createRapierPort({ api: counted, registry, source, gravity: GRAVITY });
    expect(() => driveCar(wheeled()[0]!, source, { registry, port })).toThrow(FLAT_SHAPE);
    expect([made, freed]).toEqual([1, 1]);
    expect(port.world()).toBeUndefined();
  });
});

describe('an overlapped car', () => {
  it('is eased out of a wall built into it while it moves', () => {
    const car = shapes()[0]!;
    let built = false;
    const source = sourceOf((x) => (built && x >= WALL ? GROUND_BLOCK + 12 : GROUND_BLOCK), HARD);
    const pose = againstWall(registry, car, { axis: 'x', overlap: 0.3 });
    const driven = driveCar(car, source, { registry, pose });
    let last = driven.run(Math.round(2 / STEP_SECONDS), { brake: 1 });
    // The wall is built into the car, not beside it.
    expect(furthest(driven, last.pose, 'x')).toBeGreaterThan(WALL_FACE + 0.2);

    built = true;
    source.fire({ min: [WALL, 0, -100], max: [WALL + 100, GROUND_BLOCK + 13, 100] });
    let peak = 0;
    for (let tick = 0; tick < 5 / STEP_SECONDS; tick++) {
      const next = driven.step({ brake: 1 });
      peak = Math.max(peak, movedSpeed(last.pose, next.pose));
      last = next;
    }

    expect(peak).toBeGreaterThan(0);
    expect(peak).toBeLessThanOrEqual(0.5);
    expect(furthest(driven, last.pose, 'x') - WALL_FACE).toBeLessThan(0.01);
    driven.port.release();
  });

  it('is never moved faster than half a metre a second, and comes out on its own side', () => {
    for (const car of shapes()) {
      const { peak, past, moved } = easedOut(car);
      expect.soft(peak, car.blueprint).toBeLessThanOrEqual(0.5);
      expect.soft(past, car.blueprint).toBeLessThan(0.01);
      expect.soft(moved, car.blueprint).toBeLessThan(0);
    }
  });
});

sweepGroup('every build overlapped', () => {
  it('is eased out gently and to its own side', () => {
    for (const car of wheeled()) {
      const { peak, past, moved } = easedOut(car);
      expect.soft(peak, car.blueprint).toBeLessThanOrEqual(0.5);
      expect.soft(past, car.blueprint).toBeLessThan(0.01);
      expect.soft(moved, car.blueprint).toBeLessThan(0);
    }
  });
});

/** Faster than any build drives, in metres a second. */
const FLAT_OUT = 65;

/** A wall one block thick, as terrain and as a standing board. */
const thinWalls = (): { kind: string; source: TerrainSource; obstacles?: ObstacleSource }[] => {
  const board: VehicleObstacle = {
    key: 'board',
    signature: 'board',
    build: false,
    // Long enough that no car slides off its end.
    shapes: [{ kind: 'box', centre: [WALL_FACE + 0.05, GROUND_TOP + 1.5, 0], half: [0.05, 3, 400], yaw: 0 }],
  };
  return [
    { kind: 'voxels', source: sourceOf((x) => (x === WALL ? GROUND_BLOCK + 12 : GROUND_BLOCK), HARD) },
    {
      kind: 'board',
      source: flat(),
      obstacles: { changed: () => false, near: () => ({ obstacles: [board], examined: 1 }) },
    },
  ];
};

describe('a car hitting a wall', () => {
  it('is kept on its side of one block or a board, flat out, square on or at a slant', () => {
    for (const car of shapes()) {
      for (const { kind, source, obstacles } of thinWalls()) {
        for (const slant of [0, Math.PI / 6, Math.PI / 3]) {
          for (const speed of [20, FLAT_OUT]) {
            const rotation = yawed(car.placement.yaw + slant);
            // A step's travel further back, so that it arrives at full speed.
            const overlap = -0.5 - speed * STEP_SECONDS;
            const pose = againstWall(registry, car, { axis: 'x', overlap, rotation });
            const driven = driveCar(car, source, { registry, pose, ...(obstacles && { obstacles }) });
            const level = speed * Math.cos(slant);
            throwAt(driven, { x: level, y: 0, z: -speed * Math.sin(slant) });
            const label = `${car.blueprint} ${kind} ${slant.toFixed(2)} at ${speed}`;
            expect.soft(driven.step().velocity.x, label).toBeGreaterThan(level * 0.9);
            const { depth, last } = deepest(driven, 'x', 1 / STEP_SECONDS);
            expect.soft(depth, label).toBeGreaterThan(-0.05);
            // A heavy build at speed may dip into the wall for a step, but past the middle of a block it would be
            // pushed out on the far side.
            expect.soft(depth, label).toBeLessThan(scale.blockSize / 2);
            expect.soft(furthest(driven, last.pose, 'x') - WALL_FACE, label).toBeLessThan(0.02);
            driven.port.release();
          }
        }
      }
    }
  });

  it('stops at the corner of a cargo body turned 45 degrees', () => {
    const car = parkedCars(registry).find(({ blueprint }) => blueprint === 'pickup')!;
    const pose = againstWall(registry, car, { axis: 'x', overlap: -0.4, rotation: yawed(Math.PI / 4) });
    const driven = driveCar(car, walled('x'), { registry, pose });
    const corner = worldPoints(driven, pose).reduce((far, point) => (point.x > far.x ? point : far));
    expect(driven.port.envelopes().some(({ part }) => part === 'cargo')).toBe(true);
    // It drops onto its hull first, then hits.
    driven.run(1 / STEP_SECONDS);
    throwAt(driven, { x: 6, y: 0, z: 0 });
    const { depth } = deepest(driven, 'x', 1 / STEP_SECONDS);
    expect(corner.x).toBeLessThan(WALL_FACE);
    expect(depth).toBeLessThan(0.02);
    expect(depth).toBeGreaterThan(-0.05);
  });

  it('is stopped by an open door', () => {
    const car = buildCar(registry, 'cab_over_field_car', { open: ['cab_door_far'] });
    const { leading, depth } = ledIntoWall(car, 0);
    expect(leading.fittingId).toBe('cab_door_far');
    expect(depth).toBeLessThan(0.02);
    expect(depth).toBeGreaterThan(-0.05);
  });

  it('is stopped by a carried spare', () => {
    const car = buildCar(registry, 'cab_over_field_car');
    const { leading, depth } = ledIntoWall(car, -Math.PI / 2);
    expect(leading.slot).toBeDefined();
    expect(depth).toBeLessThan(0.02);
    expect(depth).toBeGreaterThan(-0.05);
  });
});

/**
 * A full-throttle run of `car` over `source` from `pose`: how far it went, its top speed, and the largest share of its
 * speed one step took off it while it moved faster than a crawl.
 */
const run = (car: ParkedCar, source: TerrainSource, pose: BodyPose, steer: (tick: number) => number) => {
  const driven = driveCar(car, source, { registry, pose });
  let speed = 0;
  let topSpeed = 0;
  let worstShare = 0;
  let { x, z } = pose.position;
  for (let tick = 0; tick < 6 / STEP_SECONDS; tick++) {
    const step = driven.step({ throttle: 1, steer: steer(tick) });
    const now = Math.hypot(step.velocity.x, step.velocity.z);
    if (speed > 3) {
      worstShare = Math.max(worstShare, (speed - now) / speed);
    }
    speed = now;
    topSpeed = Math.max(topSpeed, now);
    ({ x, z } = step.pose.position);
  }
  driven.port.release();
  return { distance: x - pose.position.x, drift: z - pose.position.z, topSpeed, worstShare };
};

/** `pose` moved across so that the car's side towards negative z is `gap` metres past `face`. */
const besideFace = (car: ParkedCar, pose: BodyPose, face: number, gap: number): BodyPose => {
  const driven = driveCar(car, flat(), { registry, pose });
  const nearest = Math.min(...worldPoints(driven, pose).map((point) => point.z));
  driven.port.release();
  return { ...pose, position: { ...pose.position, z: pose.position.z + face + gap - nearest } };
};

/** A speed, in metres a second, past a crawl: a solver that predicts contacts ahead at speed does so by here. */
const WAY_ON = 6;

describe('a car passing what its hull does not reach', () => {
  it('keeps its speed over kerbs that slopes ease', () => {
    const car = buildCar(registry, 'saloon');
    // A raised stretch, then single raised rows.
    const lastRow = 64;
    const kerbs = sourceOf((x) =>
      (x >= 16 && x < 28) || (x >= 40 && x <= lastRow && x % 8 === 0) ? GROUND_BLOCK + 1 : GROUND_BLOCK,
    );
    // Weaving from side to side, so the kerbs are met askew.
    const weave = (tick: number) => 0.25 * (1 - Math.abs((((4 * tick) / 180) % 4) - 2));
    const parked = poseOfPlacement(car.placement);
    for (const x of [2.5, 3, 3.5, 4]) {
      const { worstShare, distance } = run(car, kerbs, { ...parked, position: { ...parked.position, x, z: 0 } }, weave);
      expect.soft(x + distance, `from ${x}`).toBeGreaterThan((lastRow + 1) * scale.blockSize);
      // Meeting a slope this long and shallow takes little of a car's level speed, even where the solver's margin
      // reaches the kerb under it; hitting that kerb's upright face takes most of it. Half is between the two.
      expect.soft(worstShare, `from ${x}`).toBeLessThan(0.5);
    }
  });

  it('goes as far beside a row of fence posts as without them', () => {
    const row = 8;
    const spacing = 8;
    const posts = sourceOf((x, z) => (z === row && x % spacing === 0 ? GROUND_BLOCK + 12 : GROUND_BLOCK), HARD);
    for (const car of shapes()) {
      // A hand's breadth off the posts.
      const pose = againstWall(registry, car, { axis: 'z', overlap: -0.2 });
      const { position } = pose;
      const z = position.z - (WALL - row) * scale.blockSize;
      const beside = { ...pose, position: { ...position, x: 0, z } };
      const { distance: alone, drift } = run(car, flat(), beside, () => 0);
      // A car whose weight sits to one side pulls that way, so the posts stand on the side it pulls away from: it must
      // not reach them by steering into them.
      const start = drift > 0 ? besideFace(car, beside, (row + 1) * scale.blockSize, 0.2) : beside;
      const passing = run(car, posts, start, () => 0);
      // Several posts to go by, fast enough that a prediction at speed would reach them.
      expect.soft(alone, car.blueprint).toBeGreaterThan(6 * spacing * scale.blockSize);
      expect.soft(passing.topSpeed, car.blueprint).toBeGreaterThan(WAY_ON);
      expect.soft(passing.distance, car.blueprint).toBeGreaterThan(alone * 0.99);
    }
  });
});

/**
 * Turns `car` by `yaw` and throws it at the wall: the envelope that leads towards it, and how far past the wall's face
 * the car got.
 */
const ledIntoWall = (car: ParkedCar, yaw: number) => {
  const pose = againstWall(registry, car, { axis: 'x', overlap: -0.15, rotation: yawed(yaw) });
  const driven = driveCar(car, walled('x'), { registry, pose });
  const { x, y, z, w } = pose.rotation;
  const turn = new Quaternion(x, y, z, w);
  const lead = ({ points }: VehicleEnvelope) =>
    Math.max(...points.map((point) => new Vector3(...point).applyQuaternion(turn).x));
  const leading = driven.port
    .envelopes()
    .reduce<VehicleEnvelope | undefined>((far, each) => (far && lead(far) >= lead(each) ? far : each), undefined)!;
  throwAt(driven, { x: 3, y: 0, z: 0 });
  const { depth } = deepest(driven, 'x', 1 / STEP_SECONDS);
  return { leading, depth };
};
