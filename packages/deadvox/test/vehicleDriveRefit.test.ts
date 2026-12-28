import type { Registry } from '@skelly/engine/content';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { type CarModel, carModelOf, copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { capture, createRuntime, registry } from './snapshotTestSupport.ts';
import { GROUND_BLOCK } from './vehicleTestSupport.ts';

const pile = { kind: 'pile' as const, pos: [0, GROUND_BLOCK + 1, 0] as [number, number, number] };

type Inventory = ReturnType<typeof createRuntime>['inventory'];

const drivenWheels = (content: Registry, inventory: Inventory, id: number) =>
  carModelOf(content, inventory.vehicles.get(id)!).wheels.filter(({ leg }) => leg !== undefined).length;

describe('refitting a drive part', () => {
  it('drives a wheel again once its stripped strut is fitted back', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const id = inventory.registerVehicle({
      placementKey: 'refit.hatchback',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const vehicle = () => inventory.vehicles.get(id)!;
    const driven = drivenWheels(registry, inventory, id);
    expect(driven).toBeGreaterThan(0);

    const strut = vehicle().fittings.find(
      (fitting) => fitting.drive !== undefined && fitting.item.type.includes('strut'),
    )!;
    // Everything that rests on the strut, nearest the strut last, so each part comes out before what holds it.
    const parts = [strut];
    for (const held of parts) {
      parts.push(...vehicle().fittings.filter(({ supportedBy }) => supportedBy.includes(held.id)));
    }
    parts.reverse();
    for (const [index, fitted] of parts.entries()) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      // A pile has no room for all of them.
      const output = { ...pile, pos: [index, GROUND_BLOCK + 1, 0] as [number, number, number] };
      expect(inventory.vehicleTransfer({ ...request, kind: 'remove', output })).toBeUndefined();
    }
    expect(drivenWheels(registry, inventory, id)).toBeLessThan(driven);

    for (const fitted of parts.toReversed()) {
      const request = {
        vehicleId: id,
        fittingId: fitted.id,
        itemUid: fitted.item.uid,
        placement: copyVehicleWorkPlacement(fitted),
      };
      expect(inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    }
    expect(drivenWheels(registry, inventory, id)).toBe(driven);
  });

  it('models the car as it was once every wheel taken off is fitted back', () => {
    const { inventory } = createRuntime(undefined, false, undefined, { registry });
    const id = inventory.registerVehicle({
      placementKey: 'refit.wheels',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    const model = () => carModelOf(registry, inventory.vehicles.get(id)!);
    const before = model();
    expect(before.wheels).not.toEqual([]);
    const fitted = before.wheels.map(
      ({ fittingId }) => inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === fittingId)!,
    );
    const requests = fitted.map((fitting) => ({
      vehicleId: id,
      fittingId: fitting.id,
      itemUid: fitting.item.uid,
      placement: copyVehicleWorkPlacement(fitting),
    }));
    for (const [index, request] of requests.entries()) {
      // A pile has no room for two wheels.
      const output = { ...pile, pos: [index, GROUND_BLOCK + 1, 0] as [number, number, number] };
      expect(inventory.vehicleTransfer({ ...request, kind: 'remove', output })).toBeUndefined();
    }
    expect(model().wheels).toEqual([]);
    for (const request of requests.toReversed()) {
      expect(inventory.vehicleTransfer({ ...request, kind: 'install' })).toBeUndefined();
    }
    expect(differences(byFittingId(model()), byFittingId(before), 'car')).toEqual([]);
  });
});

/** What a car weighs and rolls on, with each wheel read by its fitting's id rather than its place in a list. */
const byFittingId = ({ massKg, centreOfMass, inertiaDiagonal, wheels, brakes, beams, bars }: CarModel) => {
  const idAt = (index: number) => wheels[index]!.fittingId!;
  return {
    massKg,
    centreOfMass,
    inertiaDiagonal,
    wheels: Object.fromEntries(wheels.map((wheel, index) => [wheel.fittingId, { wheel, brake: brakes[index] }])),
    beams: beams.map((beam) => ({ ...beam, ends: beam.ends.map(idAt) })),
    bars: bars.map((bar) => ({ ...bar, ends: bar.ends.map(idAt) })),
  };
};

/** Where the two differ in shape or in a value, a number by more than 1e-9 of its own size. */
const differences = (actual: unknown, expected: unknown, path: string): string[] => {
  if (typeof actual === 'number' && typeof expected === 'number') {
    return Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)) ? [] : [path];
  }
  if (typeof actual === 'object' && typeof expected === 'object' && actual !== null && expected !== null) {
    const keys = new Set([...Object.keys(actual), ...Object.keys(expected)]);
    return [...keys].flatMap((key) =>
      differences(
        (actual as Record<string, unknown>)[key],
        (expected as Record<string, unknown>)[key],
        `${path}.${key}`,
      ),
    );
  }
  return Object.is(actual, expected) ? [] : [path];
};

/**
 * Content with a four-wheel-drive hatchback. Its gearbox is a serviceable part that divides the drive: the front
 * struts take its `front` output, and a serviceable shaft its `rear` one, which drives the rear axle. A plain gearbox of
 * the same mount has no outputs to give, and a shaft with a low range would gear down the rear axle alone.
 */
const SPLIT_BOX = 'fixture_split_gearbox';
const PLAIN_BOX = 'fixture_plain_gearbox';
const SHAFT = 'fixture_rear_shaft';
const LOW_SHAFT = 'fixture_low_rear_shaft';
const fourWheelRegistry = (): Registry => {
  const service = (mount: string) => ({
    mount,
    timeGameMinutes: simToGameSeconds(BASE_CLOCK, simSeconds(1)),
    qualities: {},
  });
  const serviced = (base: string, id: string, mount: string, data: object = {}) => {
    const item = registry.items.get(base)!;
    return { ...item, id, vehicle: { ...item.vehicle!, mount, ...data } };
  };
  const rearAxle = registry.items.get('hatchback_rear_axle')!;
  const shaft = serviced('prop_shaft_short', SHAFT, 'fixture_shaft');
  const factory = registry.vehicleBlueprints.get('hatchback')!;
  return {
    ...registry,
    items: new Map(registry.items)
      .set(SPLIT_BOX, serviced('hatchback_gearbox', SPLIT_BOX, 'fixture_gearbox', { split: { front: 0.5, rear: 0.5 } }))
      .set(PLAIN_BOX, serviced('hatchback_gearbox', PLAIN_BOX, 'fixture_gearbox'))
      .set(SHAFT, shaft)
      .set(LOW_SHAFT, {
        ...shaft,
        id: LOW_SHAFT,
        vehicle: { ...shaft.vehicle, capabilities: [...shaft.vehicle.capabilities, 'transmission'], lowRange: 2 },
      })
      .set(rearAxle.id, { ...rearAxle, vehicle: { ...rearAxle.vehicle!, finalDrive: 4 } }),
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set('fixture_4wd', {
      ...factory,
      id: 'fixture_4wd',
      fittings: [
        ...factory.fittings.map((fitting) => {
          // The factory's sites name parts the box rests on or holds up, which the fixture takes it away from.
          const { site: _site, ...unsited } = fitting;
          if (fitting.id === 'gearbox') {
            // A root, so its place needs no part to provide it.
            return { ...unsited, part: SPLIT_BOX, supportedBy: [], service: service('fixture_gearbox') };
          }
          if (fitting.id === 'rear_axle') {
            return { ...fitting, drive: { from: 'rear_shaft' } };
          }
          // Nothing rests on the fixture's box, which comes out on its own.
          const supportedBy = fitting.supportedBy.filter((support) => support !== 'gearbox');
          if (fitting.drive?.from === 'gearbox') {
            return { ...unsited, supportedBy, drive: { from: 'gearbox', output: 'front' } };
          }
          return { ...fitting, supportedBy };
        }),
        {
          id: 'rear_shaft',
          part: SHAFT,
          at: [0, 0.24, -0.38],
          supportedBy: [],
          service: service('fixture_shaft'),
          drive: { from: 'gearbox', output: 'rear' },
        },
      ],
    }),
  };
};

const fourWheelBuild = (content: Registry, snapshot?: Parameters<typeof createRuntime>[0]) => {
  const runtime = createRuntime(snapshot, false, undefined, { registry: content });
  const { inventory } = runtime;
  const id =
    inventory.vehicles.idForPlacementKey('swap.4wd') ??
    inventory.registerVehicle({
      placementKey: 'swap.4wd',
      blueprint: 'fixture_4wd',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
  const placement = (site: string) =>
    copyVehicleWorkPlacement(inventory.vehicles.get(id)!.sites.find((entry) => entry.id === site)!);
  const transfer = (kind: 'install' | 'remove', site: string, itemUid: number) =>
    inventory.vehicleTransfer({
      kind,
      vehicleId: id,
      fittingId: site,
      itemUid,
      placement: placement(site),
      ...(kind === 'remove' ? { output: pile } : {}),
    });
  const fittedAt = (site: string) => inventory.vehicles.get(id)!.fittings.find((fitting) => fitting.id === site);
  const looseIn = (type: string) => {
    const item = inventory.create(type);
    if (!inventory.add(item, pile)) {
      throw new Error(`Could not lay out fixture ${type}`);
    }
    return item;
  };
  /** What becomes of fitting `item` at `site`: the answers before a service job and to the transfer, and after. */
  const fitInto = (site: string, item: ReturnType<typeof looseIn>) => ({
    beforeWork: inventory.vehiclePlacementRefusal(id, { ...placement(site), id: site }, item.uid),
    transfer: transfer('install', site, item.uid),
    fitted: fittedAt(site) !== undefined,
    left: inventory.locate(item)?.kind,
  });
  return {
    runtime,
    driven: () => drivenWheels(content, inventory, id),
    transfer,
    fittedAt,
    looseIn,
    fitInto,
    refused: {
      beforeWork: coreMessage(content, 'partDoesNotFit'),
      transfer: coreMessage(content, 'partDoesNotFit'),
      fitted: false,
      left: 'pile',
    },
  };
};

describe('swapping a drive part', () => {
  it('cuts the drive when a dividing part is taken off and refuses one that lacks the outputs its site feeds', () => {
    const build = fourWheelBuild(fourWheelRegistry());
    const driven = build.driven();
    expect(driven).toBeGreaterThan(0);
    const box = build.fittedAt('gearbox')!.item;

    expect(build.transfer('remove', 'gearbox', box.uid)).toBeUndefined();
    expect(build.driven()).toBe(0);
    expect(build.fitInto('gearbox', build.looseIn(PLAIN_BOX))).toEqual(build.refused);

    expect(build.transfer('install', 'gearbox', box.uid)).toBeUndefined();
    expect(build.driven()).toBe(driven);
  });

  it('refuses a part with a low range that only some of the driven axles take their drive through', () => {
    const build = fourWheelBuild(fourWheelRegistry());
    const driven = build.driven();
    const shaft = build.fittedAt('rear_shaft')!.item;

    expect(build.transfer('remove', 'rear_shaft', shaft.uid)).toBeUndefined();
    expect(build.driven()).toBeLessThan(driven);
    expect(build.fitInto('rear_shaft', build.looseIn(LOW_SHAFT))).toEqual(build.refused);

    expect(build.transfer('install', 'rear_shaft', shaft.uid)).toBeUndefined();
    expect(build.driven()).toBe(driven);
  });

  it('keeps a cut drive through a save, and drives again once the part is refitted after it', () => {
    const content = fourWheelRegistry();
    const build = fourWheelBuild(content);
    const driven = build.driven();
    const box = build.fittedAt('gearbox')!.item;
    expect(build.transfer('remove', 'gearbox', box.uid)).toBeUndefined();

    const resumed = fourWheelBuild(content, capture(build.runtime));
    expect(resumed.driven()).toBe(0);
    expect(resumed.transfer('install', 'gearbox', box.uid)).toBeUndefined();
    expect(resumed.driven()).toBe(driven);
  });

  it('refuses a save whose part has a low range only some driven axles go through', () => {
    const content = fourWheelRegistry();
    const { runtime } = fourWheelBuild(content);
    // An open door changes the car, so the save holds its parts.
    const { vehicles } = runtime.inventory;
    vehicles.setOpen(content, vehicles.idForPlacementKey('swap.4wd')!, 'front_door_near', true);
    const saved = structuredClone(capture(runtime));
    const { vehicle } = saved.world.vehicles.instances[0]!;
    vehicle.fittings!.find((fitting) => fitting.id === 'rear_shaft')!.item.type = LOW_SHAFT;
    expect(() => fourWheelBuild(content, saved)).toThrow('Invalid vehicle drive');
  });
});

describe('restoring a saved drive', () => {
  const parked = () => {
    const runtime = createRuntime();
    const id = runtime.inventory.registerVehicle({
      placementKey: 'restore.hatchback',
      blueprint: 'hatchback',
      origin: [0, GROUND_BLOCK + 1, 0],
      facing: 'n',
    });
    return { runtime, id };
  };
  /** Content whose hatchback wires its front struts by `drive`, which an untouched saved car is built again from. */
  const rewired = (drive: (id: string) => { from: string; output?: string }): Registry => {
    const hatchback = registry.vehicleBlueprints.get('hatchback')!;
    const fittings = hatchback.fittings.map((fitting) =>
      fitting.id.startsWith('front_strut_') ? { ...fitting, drive: drive(fitting.id) } : fitting,
    );
    return {
      ...registry,
      vehicleBlueprints: new Map(registry.vehicleBlueprints).set('hatchback', { ...hatchback, fittings }),
    };
  };
  const load = (content: Registry) =>
    createRuntime(structuredClone(capture(parked().runtime)), false, undefined, { registry: content });

  it('refuses a saved car whose drive links run round a loop', () => {
    const looped = rewired((id) => ({ from: id === 'front_strut_near' ? 'front_strut_far' : 'front_strut_near' }));
    expect(() => load(looped)).toThrow('Invalid vehicle drive');
  });

  it('refuses a saved car whose drive link names an output its part does not have', () => {
    const unsplit = rewired(() => ({ from: 'gearbox', output: 'front' }));
    expect(() => load(unsplit)).toThrow('Invalid vehicle drive');
  });

  it('refuses a save whose part is wired other than its site', () => {
    const { runtime, id } = parked();
    // An open door changes the car, so the save holds its parts.
    runtime.inventory.vehicles.setOpen(registry, id, 'front_door_near', true);
    const miswired = structuredClone(capture(runtime));
    const { vehicle } = miswired.world.vehicles.instances[0]!;
    vehicle.fittings!.find((fitting) => fitting.id === 'front_strut_near')!.drive = { from: 'engine' };
    expect(() => createRuntime(miswired)).toThrow('Invalid vehicle drive');
  });
});
