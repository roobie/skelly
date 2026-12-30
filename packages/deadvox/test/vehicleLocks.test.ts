// A lock a driver has engaged lasts as long as the parts that make it. The shipped builds have no lockable parts, so
// these cases give the classic 4×4's transfer case and rear axle differentials of their own.
import type { Registry } from '@skelly/engine/content';
import { Inventory } from '@skelly/engine/inventory';
import { carModelOf, Powertrain } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const base = baseRegistry();

/** `base` with `lockable` on the part `id`, its outputs no longer fixed together. */
const lockable = (
  items: Registry['items'],
  id: string,
  lock: { role: 'centre' | 'rear'; initiallyLocked?: boolean },
) => {
  const item = items.get(id)!;
  const { coupled: _, ...part } = item.vehicle!;
  return new Map(items).set(id, { ...item, vehicle: { ...part, lockable: lock } });
};

const registry: Registry = {
  ...base,
  items: lockable(
    lockable(base.items, 'classic_4x4_transfer_case', { role: 'centre', initiallyLocked: true }),
    'classic_4x4_rear_axle',
    { role: 'rear' },
  ),
};

/** A parked classic 4×4, and what its driver and its mechanic do to it. */
const lockingCar = () => {
  const inventory = new Inventory(registry);
  const { vehicles } = inventory;
  const id = inventory.registerVehicle({
    blueprint: 'classic_4x4',
    placementKey: 'locks.car',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const vehicle = () => vehicles.get(id)!;
  const powertrain = () => {
    const car = carModelOf(registry, vehicle());
    const still = car.wheels.map(() => 0);
    const built = new Powertrain(
      car.drive!,
      car.wheels.map(({ leg }) => leg),
      1 / 60,
      vehicles.driven(id)?.powertrain ?? { running: false },
    );
    return { built, still };
  };
  return {
    vehicles,
    id,
    vehicle,
    /** The stage the drive has in. */
    locked: () => powertrain().built.selected.locks,
    /** Presses for the next stage, standing still. */
    press: () => {
      const { built, still } = powertrain();
      built.changeLocks(still);
      vehicles.keepDriven(id, { handbrake: false, powertrain: built.state() });
    },
    takeOff: (fittingId: string) => {
      const before = vehicle();
      const taken = before.fittings.find((fitting) => fitting.id === fittingId)!;
      vehicles.replace(registry, id, { ...before, fittings: before.fittings.filter((fitting) => fitting !== taken) });
      return () => vehicles.replace(registry, id, before);
    },
    /** Another part of the same type in the place of the one fitted. */
    swap: (fittingId: string) => {
      const before = vehicle();
      vehicles.replace(registry, id, {
        ...before,
        fittings: before.fittings.map((fitting) =>
          fitting.id === fittingId ? { ...fitting, item: inventory.create(fitting.item.type) } : fitting,
        ),
      });
    },
  };
};

describe('a driver’s locks and the parts they are made of', () => {
  it('keeps the stages whose parts are unchanged, and releases from the first that changed', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    car.takeOff('bonnet');
    expect(car.locked(), 'a part the drive does not go through').toBe('rear');
    car.swap('rear_axle');
    expect(car.locked(), 'another rear axle').toBe('centre');
    car.swap('transfer_case');
    expect(car.locked(), 'another transfer case').toBe('open');
  });

  it('releases a lock whose wheel is taken off, and does not engage it again when the wheel goes back', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    const refit = car.takeOff('rear_wheel_near');
    expect(car.locked()).toBe('centre');
    refit();
    expect(car.locked()).toBe('centre');
  });

  it('releases every lock once a shaft that feeds them is gone, and leaves new ones released', () => {
    const car = lockingCar();
    car.press();
    expect(car.locked()).toBe('rear');

    const refit = car.takeOff('prop_shaft');
    expect(car.locked()).toBe('open');
    refit();
    expect(car.locked()).toBe('open');
  });

  it('releases a lock the build came with when its part changes, though nobody has tried to start the car', () => {
    const car = lockingCar();
    car.swap('transfer_case');
    expect(car.locked()).toBe('open');
  });

  it('refuses a saved choice of locks the build does not offer', () => {
    const car = lockingCar();
    car.press();
    const saved = car.vehicles.snapshotState();
    const restore = (locks: 'rear' | 'front') => {
      const [{ id, vehicle }] = structuredClone(saved).instances as [(typeof saved.instances)[number]];
      const driven = vehicle.driven!;
      const changed = { ...vehicle, driven: { ...driven, powertrain: { ...driven.powertrain!, locks } } };
      new Inventory(registry).vehicles.restoreState(registry, { ...saved, instances: [{ id, vehicle: changed }] });
    };

    expect(() => restore('rear')).not.toThrow();
    expect(() => restore('front')).toThrow('Invalid vehicle locks');
  });
});
