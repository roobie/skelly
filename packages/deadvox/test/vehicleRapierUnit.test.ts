/**
 * The port picks the solver's distance unit by the car's speed. That may change how fast anything may move, and nothing
 * about how a car handles.
 */

import type { DriveInput, MotionStep } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { shiftedByBench } from '../src/debug/driveSpike/spikeWorld.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { createRapierPort, SOLVER_UNITS, type SolverUnits } from '../src/vehicleMotion/rapierPort.ts';
import {
  againstWall,
  bodyOf,
  driveCar,
  flat,
  furthest,
  loadSolver,
  movedSpeed,
  poseOfPlacement,
  speedOf,
  throwAt,
  unitOf,
  WALL_FACE,
  walled,
} from './vehicleRapierSupport.ts';
import { api, driveSpikeRegistry, GRAVITY, parkedCars } from './vehicleTestSupport.ts';

const registry = driveSpikeRegistry();
const carOf = (id: string) => parkedCars(registry).find(({ blueprint }) => blueprint === id)!;
const seconds = (value: number): number => Math.round(value / STEP_SECONDS);

/** The solver's own unit at every speed, which limits nothing a car does here. */
const STOCK: SolverUnits = { slow: 1, fast: 1, fromSpeed: SOLVER_UNITS.fromSpeed };

beforeAll(async () => void (await loadSolver()));

describe('a car at any speed', () => {
  it.each([SOLVER_UNITS.fromSpeed - 1, SOLVER_UNITS.fromSpeed + 1, 70])('keeps the %f m/s it is thrown at', (speed) => {
    const car = carOf('saloon');
    // Well above the ground, so nothing but the air holds it back.
    const driven = driveCar(car, flat(), { registry, pose: poseOfPlacement(car.placement, 20) });
    throwAt(driven, { x: speed, y: 0, z: 0 });
    const { velocity } = driven.run(seconds(0.2));
    expect(velocity.x).toBeGreaterThan(speed * 0.97);
    driven.port.release();
  });
});

/**
 * A full-throttle run up past the speed the unit changes at and on past the slow unit's own limit, braking back down,
 * then held at the changing speed: the steps of it, on `units`.
 */
const upAndDown = (units: SolverUnits): MotionStep[] => {
  const car = carOf('muscle_car');
  const model = shiftedByBench(car.model);
  const source = flat();
  const port = createRapierPort({ api, registry, source, gravity: GRAVITY, units });
  const driven = driveCar({ ...car, model }, source, { registry, port });
  let speed = 0;
  const steps: MotionStep[] = [];
  const hold = (count: number, input: () => Partial<DriveInput>) => {
    for (let done = 0; done < count; done++) {
      const step = driven.step(input());
      speed = speedOf(step.velocity);
      steps.push(step);
    }
  };
  hold(seconds(14), () => ({ throttle: 1 }));
  hold(seconds(12), () => ({ brake: 1 }));
  // On and off the pedals about that speed, so the unit keeps changing.
  hold(seconds(8), () => (speed < SOLVER_UNITS.fromSpeed ? { throttle: 1 } : { brake: 0.3 }));
  driven.port.release();
  return steps;
};

describe('a run through the speed the unit changes at', () => {
  it('goes as it does on the stock unit, in speed and in suspension', () => {
    const chosen = upAndDown(SOLVER_UNITS);
    const stock = upAndDown(STOCK);
    const speeds = chosen.map(({ velocity }) => speedOf(velocity));
    const crossings = speeds.filter(
      (speed, at) => at > 0 && speed < SOLVER_UNITS.fromSpeed !== speeds[at - 1]! < SOLVER_UNITS.fromSpeed,
    );
    expect(crossings.length).toBeGreaterThan(10);
    // The slow unit would have held it to this.
    expect(Math.max(...speeds)).toBeGreaterThan(400 * SOLVER_UNITS.slow);
    let apart = 0;
    chosen.forEach((step, at) => {
      apart = Math.max(
        apart,
        Math.abs(speeds[at]! - speedOf(stock[at]!.velocity)),
        ...step.wheels.map(({ suspensionMetres }, wheel) =>
          Math.abs(suspensionMetres - stock[at]!.wheels[wheel]!.suspensionMetres),
        ),
      );
    });
    expect(apart).toBeLessThan(1e-3);
  });
});

describe('a car that hit a wall fast', () => {
  it('comes down to the slow unit, and is eased out of what it then overlaps', () => {
    const car = carOf('saloon');
    const driven = driveCar(car, walled('x'), {
      registry,
      pose: againstWall(registry, car, { axis: 'x', overlap: -0.5 }),
    });
    driven.run(seconds(1));
    const resting = unitOf(driven);
    throwAt(driven, { x: 30, y: 0, z: 0 });
    driven.step();
    expect(unitOf(driven)).toBeGreaterThan(resting);
    let last = driven.run(seconds(6));
    expect(unitOf(driven)).toBe(resting);

    const body = bodyOf(driven);
    const { x, y, z } = last.pose.position;
    body.setTranslation({ x: x + WALL_FACE + 0.3 - furthest(driven, last.pose, 'x'), y, z }, true);
    body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    last = driven.step();
    let peak = 0;
    for (let tick = 0; tick < seconds(5); tick++) {
      const next = driven.step();
      peak = Math.max(peak, movedSpeed(last.pose, next.pose));
      last = next;
    }
    expect(peak).toBeLessThanOrEqual(0.5);
    expect(furthest(driven, last.pose, 'x') - WALL_FACE).toBeLessThan(0.01);
    driven.port.release();
  });
});
