/**
 * The production port's shapes against the ground, on parked builds read from content: envelopes and solver settings
 * decide what an overlapped, crashing, overturned or short car does.
 */

import type { MotionStep, VehicleEnvelope } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { createRapierPort } from '../src/vehicleMotion/rapierPort.ts';
import {
  api,
  driveSpikeRegistry,
  GRAVITY,
  GROUND_BLOCK,
  HARD,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';
import { sweepGroup } from './sweeps.ts';
import {
  againstWall,
  buildCar,
  type Driven,
  driveCar,
  flat,
  furthest,
  loadSolver,
  movedSpeed,
  throwAt,
  WALL,
  WALL_FACE,
  walled,
  worldPoints,
  yawed,
} from './vehicleRapierSupport.ts';

const registry = driveSpikeRegistry();
const wheeled = () => parkedCars(registry).filter(({ model }) => model.wheels.length >= 3);

/** The lightest, the middle and the heaviest wheeled builds, and one on tracks. */
const shapes = (): ParkedCar[] => {
  const byMass = wheeled().sort((a, b) => a.model.massKg - b.model.massKg);
  const tracked = byMass.find(({ model }) => model.wheels.some(({ trackSide }) => trackSide !== undefined))!;
  return [byMass[0]!, byMass[Math.floor(byMass.length / 2)]!, byMass.at(-1)!, tracked];
};

/** How far the car gets past the wall on `axis` over `steps`, and the last step. */
const deepest = (driven: Driven, axis: 'x' | 'z', steps: number): { depth: number; last: MotionStep } => {
  let depth = Number.NEGATIVE_INFINITY;
  let last = driven.step();
  for (let tick = 0; tick < steps; tick++) {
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

describe('a car hitting a wall', () => {
  it('stops at its face at 20 metres a second', () => {
    for (const car of shapes()) {
      const driven = driveCar(car, walled('x'), {
        registry,
        pose: againstWall(registry, car, { axis: 'x', overlap: -0.5 }),
      });
      throwAt(driven, { x: 20, y: 0, z: 0 });
      expect.soft(driven.step().velocity.x, car.blueprint).toBeGreaterThan(19);
      const { depth } = deepest(driven, 'x', 1 / STEP_SECONDS);
      expect.soft(depth, car.blueprint).toBeLessThan(0.02);
      expect.soft(depth, car.blueprint).toBeGreaterThan(-0.05);
      driven.port.release();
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
