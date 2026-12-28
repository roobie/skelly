import { buildRegistry } from '@skelly/engine/content';
import { IDLE_INPUT } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { RAYCAST_TUNING } from '../src/vehicleMotion/raycastModel.ts';
import { vehicleTrackSources } from './baseContentFiles.ts';
import { VehicleBench } from './vehicleBench.ts';
import { loadSolver } from './vehicleRapierSupport.ts';
import { api, FLAT, GROUND_BLOCK, parkedCars, sharedRegistry, sourceOf } from './vehicleTestSupport.ts';

beforeAll(async () => void (await loadSolver()));

const saloon = () => parkedCars(sharedRegistry()).find(({ blueprint }) => blueprint === 'saloon')!;

/** The saloon with every wheel on a spring of `rate` cycles a second, or on parts that state none. */
const sprung = (rate?: number) => {
  const car = saloon();
  const wheels = car.model.wheels.map(({ springCyclesPerSimSecond: _, ...wheel }) =>
    rate === undefined ? wheel : { ...wheel, springCyclesPerSimSecond: rate },
  );
  return { ...car, model: { ...car.model, wheels } };
};

/** Metres each of two diagonally opposite wheels stands above the other two: ground twisted under the car. */
const TWIST_PAD = 0.12;

/** A car set down with a pad under its first and last wheels, settled on the handbrake. */
const onTwistedGround = (car: ReturnType<typeof sprung>) => {
  const bench = new VehicleBench({ source: sourceOf(FLAT), handShifted: true });
  bench.addCar(car, { lift: TWIST_PAD + 0.02 });
  const set = bench.carPose();
  const turn = new Quaternion(set.rotation.x, set.rotation.y, set.rotation.z, set.rotation.w);
  for (const wheel of [car.model.wheels[0]!, car.model.wheels.at(-1)!]) {
    const at = new Vector3(...wheel.axle).applyQuaternion(turn).add(set.position);
    bench.port.world()!.createCollider(
      api.ColliderDesc.cuboid(0.3, TWIST_PAD / 2, 0.45)
        .setTranslation(at.x, (GROUND_BLOCK + 1) * 0.5 + TWIST_PAD / 2, at.z)
        .setRotation(turn),
    );
  }
  for (let step = 0; step < 4 / STEP_SECONDS; step++) {
    bench.driveInput = { ...IDLE_INPUT, handbrake: true };
    bench.step();
  }
  return bench;
};

/** Metres the car gets in first gear at full throttle. */
const driven = (bench: VehicleBench) => {
  const from = bench.carPose().position;
  for (let step = 0; step < 4 / STEP_SECONDS; step++) {
    bench.driveInput = { ...IDLE_INPUT, throttle: 1, shift: 1 };
    bench.step();
  }
  const to = bench.carPose().position;
  return Math.hypot(to.x - from.x, to.z - from.z);
};

const wheelsDown = (bench: VehicleBench) => bench.wheelPoses().filter(({ inContact }) => inContact).length;

describe('the spring a car’s parts state', () => {
  it('reaches the wheel it stands on from the content that states it', () => {
    // A rate no shipped part states, in place of every one a part does.
    const stated = 7;
    const sources = vehicleTrackSources().map(({ source, data }) => ({
      source,
      data: JSON.parse(JSON.stringify(data), (key, value) => (key === 'springCyclesPerSimSecond' ? stated : value)),
    }));
    const car = parkedCars(buildRegistry(sources).registry).find(({ blueprint }) => blueprint === 'saloon')!;

    expect(car.model.wheels.map((wheel) => wheel.springCyclesPerSimSecond)).toStrictEqual(
      car.model.wheels.map(() => stated),
    );
  });

  it('keeps every wheel down and the car driving on twisted ground where a stiffer one lifts a wheel and strands it', () => {
    const stiff = onTwistedGround(sprung(3));
    const soft = onTwistedGround(sprung(1.2));

    expect(wheelsDown(stiff)).toBeLessThan(4);
    expect(wheelsDown(soft)).toBe(4);
    expect(driven(stiff)).toBeLessThan(0.5);
    expect(driven(soft)).toBeGreaterThan(3);
    stiff.dispose();
    soft.dispose();
  });

  it('is the shared rate for a wheel whose parts state none', () => {
    const loads = (car: ReturnType<typeof sprung>) => {
      const bench = onTwistedGround(car);
      const found = bench.wheelPoses().map((wheel) => (wheel.inContact ? wheel.loadNewtons : 0));
      bench.dispose();
      return found;
    };

    expect(loads(sprung())).toStrictEqual(loads(sprung(RAYCAST_TUNING.suspensionHz)));
  });
});
