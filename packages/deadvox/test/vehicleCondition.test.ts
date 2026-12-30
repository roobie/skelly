// What a fitted part's condition leaves a vehicle able to do (`docs/vehicles.md`, "A worn part does less"). The shipped
// builds have no lockable parts, so these give the classic 4×4's transfer case and rear axle differentials of their own.
import type { Registry } from '@skelly/engine/content';
import { Inventory } from '@skelly/engine/inventory';
import {
  carModelOf,
  type MotionStep,
  missingForDrive,
  parkedPlacementOf,
  partConsequences,
  starterRefusal,
} from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { baseRegistry } from './baseRegistry.ts';
import { scale } from './snapshotTestSupport.ts';
import { type DriveGame, driveGame } from './vehicleDriveReplaySupport.ts';
import { type Driven, driveCar, flat, loadSolver } from './vehicleRapierSupport.ts';
import { GROUND_BLOCK } from './vehicleTestSupport.ts';

beforeAll(async () => void (await loadSolver()));

const base = baseRegistry();

/** `items` with a differential in the part `id`, its outputs no longer fixed together. */
const lockable = (items: Registry['items'], id: string, role: 'centre' | 'rear'): Registry['items'] => {
  const item = items.get(id)!;
  const { coupled: _, ...part } = item.vehicle!;
  return new Map(items).set(id, { ...item, vehicle: { ...part, lockable: { role } } });
};

const locking: Registry = {
  ...base,
  items: lockable(lockable(base.items, 'classic_4x4_transfer_case', 'centre'), 'classic_4x4_rear_axle', 'rear'),
};

/** The condition down to which the part `type` works as new. */
const healthy = (type: string): number => base.items.get(type)!.vehicle!.wornEffect?.healthyCondition ?? 0.5;

/** Each fitting named, at `condition`. */
const allAt = (condition: number, ...ids: string[]): Record<string, number> =>
  Object.fromEntries(ids.map((id) => [id, condition]));

/** A parked build of `content` with the parts named in `wear` brought down to the condition given. */
const parked = (
  blueprint: string,
  { wear = {}, content = base }: { wear?: Readonly<Record<string, number>>; content?: Registry } = {},
) => {
  const inventory = new Inventory(content);
  const id = inventory.registerVehicle({
    blueprint,
    placementKey: 'condition.car',
    origin: [0, GROUND_BLOCK + 1, 0],
    facing: 'n',
  });
  const vehicle = () => inventory.vehicles.get(id)!;
  const fitted = (fittingId: string) => vehicle().fittings.find((fitting) => fitting.id === fittingId)!.item;
  const setCondition = (fittingId: string, condition: number): void => {
    const item = fitted(fittingId);
    inventory.changeCondition(item.uid, condition - item.condition);
  };
  for (const [fittingId, condition] of Object.entries(wear)) {
    setCondition(fittingId, condition);
  }
  return {
    inventory,
    id,
    vehicle,
    fitted,
    setCondition,
    model: () => carModelOf(content, vehicle()),
    driven: (contactModel?: ContactModelName): Driven =>
      driveCar(
        {
          blueprint,
          vehicle: vehicle(),
          model: carModelOf(content, vehicle()),
          placement: parkedPlacementOf(vehicle(), scale.blockSize),
        },
        flat(),
        { registry: content, ...(contactModel && { contactModel }) },
      ),
  };
};

/** Every fitting of `blueprint`, each at the lowest condition at which it still works as new. */
const markedButSound = (blueprint: string): Record<string, number> =>
  Object.fromEntries(base.vehicleBlueprints.get(blueprint)!.fittings.map(({ id, part }) => [id, healthy(part)]));

const gearboxOf = (blueprint: string) =>
  base.vehicleBlueprints
    .get(blueprint)!
    .fittings.map(({ part }) => base.items.get(part)!.vehicle!.gearbox)
    .find(Boolean)!;

/** Sets off, changes up, turns and brakes, returning everything each step leaves behind. */
const trace = (driven: Driven): unknown[] => {
  const steps: unknown[] = [];
  const run = (count: number, input: Parameters<Driven['step']>[0]) => {
    for (let step = 0; step < count; step++) {
      const { pose, velocity, wheels, reading } = driven.step(input);
      steps.push([pose, velocity, wheels, reading, driven.powertrain!.takeWork(), driven.powertrain!.state()]);
    }
  };
  run(150, { throttle: 1 });
  run(1, { throttle: 1, shift: 2 });
  run(90, { throttle: 1, steer: 0.5 });
  run(60, { brake: 1 });
  return steps;
};

/** Where a car is after `count` steps of full throttle. */
const fullThrottle = (driven: Driven, count: number): MotionStep => driven.run(count, { throttle: 1 });

const speed = ({ velocity: { x, z } }: MotionStep): number => Math.sqrt(x * x + z * z);

/** The wheels of `model` the drive reaches. */
const driving = ({ wheels }: ReturnType<typeof carModelOf>): string[] =>
  wheels.flatMap(({ fittingId, leg }) => (leg === undefined ? [] : [fittingId!]));

describe('a part in good condition', () => {
  it.each(['manual', 'automatic'] as const)('drives a %s car exactly as a new one does', (shift) => {
    const blueprint = shift === 'manual' ? 'classic_4x4' : 'taxi';
    expect(gearboxOf(blueprint).shift).toBe(shift);
    for (const contactModel of ['raycast', 'arcade'] as const) {
      const fresh = trace(parked(blueprint).driven(contactModel));
      const marked = trace(parked(blueprint, { wear: markedButSound(blueprint) }).driven(contactModel));
      expect(marked).toEqual(fresh);
    }
  });
});

describe('a worn part', () => {
  it('gives less from a worn engine, both in speed and in work at the crank', () => {
    const run = (wear: Record<string, number>) => {
      const driven = parked('classic_4x4', { wear }).driven('raycast');
      let [last, work] = [driven.step({ throttle: 1 }), 0];
      for (let step = 0; step < 180; step++) {
        last = driven.step({ throttle: 1 });
        work += driven.powertrain!.takeWork()?.crankNewtonMetres ?? 0;
      }
      return { speed: speed(last), work };
    };
    const [sound, worn] = [run({}), run({ engine: 0.15 })];
    expect(worn.speed).toBeLessThan(sound.speed);
    expect(worn.work).toBeLessThan(sound.work);
  });

  it.each(['classic_4x4', 'taxi'])(
    'takes no top gear from a worn box and keeps first and reverse (%s)',
    (blueprint) => {
      const gears = gearboxOf(blueprint).ratios.length;
      const driven = parked(blueprint, { wear: { gearbox: 0.05 } }).driven('raycast');
      const powertrain = driven.powertrain!;
      expect(powertrain.gearLost(gears)).toBe(true);
      expect(powertrain.gearLost(1)).toBe(false);
      expect(powertrain.gearLost(-1)).toBe(false);
      for (let step = 0; step < 240; step++) {
        driven.step(step === 0 ? { throttle: 1, shift: gears } : { throttle: 1 });
        expect(powertrain.gearLost(powertrain.state().gear)).toBe(false);
      }
      expect(speed(driven.step({ throttle: 1 }))).toBeGreaterThan(0);
    },
  );

  it('drags the car towards a bad corner, and both ways alike only slow it', () => {
    // Each car faces along x, so z is to its side.
    const run = (wear: Record<string, number>) => fullThrottle(parked('saloon', { wear }).driven('raycast'), 300);
    const sound = run({});
    const [near, far, both] = [
      run(allAt(0.05, 'front_wheel_near')),
      run(allAt(0.05, 'front_wheel_far')),
      run(allAt(0.05, 'front_wheel_near', 'front_wheel_far')),
    ];
    const aside = (step: MotionStep) => step.pose.position.z - sound.pose.position.z;
    expect(aside(near) * aside(far)).toBeLessThan(0);
    expect(Math.abs(aside(both))).toBeLessThan(Math.min(Math.abs(aside(near)), Math.abs(aside(far))) / 4);
    expect(both.pose.position.x).toBeLessThan(sound.pose.position.x);
  });

  it('slows a car the arcade model drives', () => {
    const run = (wear: Record<string, number>) => fullThrottle(parked('classic_4x4', { wear }).driven('arcade'), 180);
    expect(speed(run(allAt(0.05, 'front_wheel_near')))).toBeLessThan(speed(run({})));
  });
});

describe('a failed part', () => {
  it('takes only its own branch, and leaves every lock the drive still has to join what it can', () => {
    const car = parked('classic_4x4', { content: locking });
    const sound = car.model();
    expect(sound.drive!.locks!.steps.length).toBeGreaterThan(1);

    car.setCondition('prop_shaft', 0);
    const front = car.model();
    expect(driving(front)).toEqual(['front_wheel_near', 'front_wheel_far']);
    expect(front.drive!.locks!.steps.map(({ role }) => role)).toEqual(
      sound.drive!.locks!.steps.map(({ role }) => role),
    );

    car.setCondition('front_prop_shaft', 0);
    expect(driving(car.model())).toEqual([]);
  });

  it('sends nothing to the wheels behind it, however the locks are set', () => {
    const car = parked('classic_4x4', { content: locking, wear: allAt(0, 'prop_shaft') });
    const driven = driveCar(
      {
        blueprint: 'classic_4x4',
        vehicle: car.vehicle(),
        model: car.model(),
        placement: parkedPlacementOf(car.vehicle(), scale.blockSize),
      },
      flat(),
      { registry: locking, contactModel: 'raycast' },
    );
    driven.step({ changeLocks: true });
    let reached = 0;
    for (let step = 0; step < 90; step++) {
      const { reading } = driven.step({ throttle: 1 });
      for (const [index, torque] of reading!.torques.entries()) {
        const { fittingId } = car.model().wheels[index]!;
        if (fittingId!.startsWith('rear')) {
          expect(torque).toBe(0);
        } else {
          reached = Math.max(reached, Math.abs(torque));
        }
      }
    }
    expect(reached).toBeGreaterThan(0);
  });

  it('keeps a failed wheel where it stands', () => {
    const car = parked('classic_4x4');
    const sound = car.model().wheels;
    car.setCondition('rear_wheel_near', 0);
    const { wheels } = car.model();
    expect(wheels.map(({ axle }) => axle)).toEqual(sound.map(({ axle }) => axle));
    expect(driving(car.model())).not.toContain('rear_wheel_near');
  });

  it('is named as failed and to be replaced, and replacing it drives the car again', () => {
    const car = parked('classic_4x4', { wear: allAt(0, 'prop_shaft', 'front_prop_shaft') });
    const missing = missingForDrive(base, car.vehicle())!;
    expect(missing.shared.length).toBeGreaterThan(0);
    expect(missing.shared.every(({ failed }) => failed)).toBe(true);
    for (const { id } of missing.shared) {
      expect(partConsequences(base, car.vehicle()).get(id)).toEqual({ kind: 'noDrive' });
      car.setCondition(id, 1);
    }
    expect(missingForDrive(base, car.vehicle())).toBeUndefined();
    expect(driving(car.model()).length).toBeGreaterThan(0);
  });

  it.each([
    ['engine', 'failedEngine'],
    ['starter_motor', 'failedStartParts'],
    ['fuel_pump', 'failedStartParts'],
    ['battery', 'failedBattery'],
    ['fuel_tank', 'failedFuelTank'],
  ] as const)('refuses a start as failed, not missing or empty: %s', (fittingId, refusal) => {
    const car = parked('classic_4x4', { wear: { [fittingId]: 0 } });
    expect(starterRefusal(base, car.vehicle())).toBe(refusal);
  });

  it('takes its condition with it when it is moved to another car', () => {
    const car = parked('classic_4x4', { wear: { gearbox: 0 } });
    const donor = parked('classic_4x4');
    const build = donor.vehicle();
    donor.inventory.vehicles.replace(base, donor.id, {
      ...build,
      fittings: build.fittings.map((fitting) =>
        fitting.id === 'gearbox' ? { ...fitting, item: car.fitted('gearbox') } : fitting,
      ),
    });
    expect(driving(donor.model())).toEqual([]);
  });
});

describe('a part that wears while its car is driven', () => {
  /** Frames at the wheel with the throttle held. */
  const drive = (game: DriveGame, frames: number): void => {
    game.press('drive.throttle');
    game.frames(frames);
    game.release('drive.throttle');
  };
  const underWay = (game: DriveGame) => {
    game.startRecording();
    game.press('drive.starter');
    game.frames(90);
    game.release('drive.starter');
    drive(game, 180);
  };
  const state = (game: DriveGame) => ({
    motion: game.port.snapshot(),
    driven: game.inventory.vehicles.driven(game.id),
    carried: game.inventory.vehicles.carried(game.id),
  });
  const wearEngine = (game: DriveGame): void => {
    const { item } = game.inventory.vehicles.get(game.id)!.fittings.find(({ id }) => id === 'engine')!;
    game.inventory.changeCondition(item.uid, -0.8);
  };
  const forward = (game: DriveGame) => game.session.drive.view(game.id)!.roadSpeed;

  it('takes effect on the next step with the car still moving, and a save goes on the same', () => {
    const [sound, worn] = [driveGame({ blueprint: 'classic_4x4' }), driveGame({ blueprint: 'classic_4x4' })];
    underWay(sound);
    underWay(worn);
    expect(worn.inventory.vehicles.carried(worn.id)?.moving).toBe(true);
    expect(state(worn)).toEqual(state(sound));
    const was = forward(worn);
    wearEngine(worn);
    drive(sound, 2);
    drive(worn, 2);
    // The body is not set down again, so the car keeps nearly all its speed, and gains less of it than the sound one.
    expect(forward(worn)).toBeGreaterThan(was * 0.9);
    drive(sound, 90);
    drive(worn, 90);
    expect(forward(worn)).toBeLessThan(forward(sound));

    const restored = driveGame({ blueprint: 'classic_4x4', restore: worn.capture() });
    for (const game of [worn, restored]) {
      drive(game, 60);
      game.frames(60);
    }
    expect(state(restored)).toEqual(state(worn));
  });
});
