/**
 * The production port's save and restore, and the ground it reads: a restored drive goes on as the one it was taken
 * from, and the ground under a moving car may change.
 */

import type { DriveInput, MotionStep } from '@skelly/engine/vehicles';
import { toChunk } from '@skelly/engine/world';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { type RapierPortState, SOLVER_UNITS } from '../src/vehicleMotion/rapierPort.ts';
import { driveSpikeRegistry, GROUND_BLOCK, HARD, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';
import {
  againstWall,
  type Driven,
  driveCar,
  flat,
  furthest,
  GROUND_TOP,
  loadSolver,
  movedSpeed,
  poseOfPlacement,
  throwAt,
  unitOf,
  WALL,
  WALL_FACE,
  walled,
} from './vehicleRapierSupport.ts';

const registry = driveSpikeRegistry();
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

  it('eases out a car a wall is built into, gently and to its own side', () => {
    const car = saloon();
    let built = false;
    const source = sourceOf((x) => (built && x >= WALL ? GROUND_BLOCK + 12 : GROUND_BLOCK), HARD);
    const pose = againstWall(registry, car, { axis: 'x', overlap: 0.3 });
    const driven = driveCar(car, source, { registry, pose });
    const settled = driven.run(seconds(3));
    expect(furthest(driven, settled.pose, 'x')).toBeGreaterThan(WALL_FACE + 0.2);
    built = true;
    source.fire({
      min: [WALL, GROUND_BLOCK + 1, 0],
      max: [WALL + 4, GROUND_BLOCK + 13, Math.ceil(GROUND_TOP * 40)],
    });
    let peak = 0;
    let last = settled;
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
