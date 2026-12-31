// The work sites a vehicle gives the Work on screen, read from a live session.
import type { Registry } from '@skelly/engine/content';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import type { Item } from '@skelly/engine/inventory';
import { coreMessage } from '@skelly/engine/text';
import { copyVehicleWorkPlacement, missingForDrive, type VehicleWorkPlacement } from '@skelly/engine/vehicles';
import { CHUNK } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { blockId, createRuntime, fixtureActorColumn, type Runtime, scale } from './snapshotTestSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

const jobSeconds = 2;
const plateType = 'fixture_riser';
const tankSiteKey = 'fuel_tank';

/** Content with work on two parts content gives none: a plate that goes on as an add-on, and the tank's own site. */
const fixtureRegistry = (): Registry => {
  const base = baseRegistry();
  const items = new Map(base.items);
  const timeGameMinutes = simToGameSeconds(BASE_CLOCK, simSeconds(jobSeconds));
  const plate = items.get('mounting_plate')!;
  items.set(plateType, {
    ...plate,
    id: plateType,
    vehicle: {
      ...plate.vehicle!,
      addon: { requires: 'load_floor' },
      service: { mount: plate.vehicle!.mount!, timeGameMinutes, qualities: {} },
    },
  });
  const tank = items.get('hatchback_fuel_tank')!;
  items.set(tank.id, { ...tank, vehicle: { ...tank.vehicle!, mount: 'fixture_tank' } });
  const hatchback = base.vehicleBlueprints.get('hatchback')!;
  const shell = items.get('hatchback_shell')!;
  items.set(shell.id, {
    ...shell,
    vehicle: { ...shell.vehicle!, sites: { ...shell.vehicle!.sites, [tankSiteKey]: 'Fixture tank site' } },
  });
  const vehicleBlueprints = new Map(base.vehicleBlueprints).set('hatchback', {
    ...hatchback,
    fittings: hatchback.fittings.map((fitting) =>
      fitting.id === 'fuel_tank'
        ? {
            ...fitting,
            service: { mount: 'fixture_tank', timeGameMinutes, qualities: {} },
            site: { provider: shell.id, key: tankSiteKey },
          }
        : fitting,
    ),
  });
  return { ...base, items, vehicleBlueprints };
};

const registry = fixtureRegistry();
const spawn: [number, number, number] = [
  fixtureActorColumn[0] * CHUNK + 8.5,
  (scale.maxCy - 1) * CHUNK + 1.0001,
  fixtureActorColumn[1] * CHUNK + 8.5,
];

/** A vehicle parked beside the player, who stands on a floor with empty hands. */
const stage = (absent: string[] = [], blueprint = 'hatchback') => {
  const runtime = createRuntime(undefined, false, undefined, { registry, spawn });
  for (let dx = -6; dx <= 6; dx++) {
    for (let dz = -6; dz <= 6; dz++) {
      runtime.world.setBlock(
        Math.floor(spawn[0]) + dx,
        Math.floor(spawn[1]) - 1,
        Math.floor(spawn[2]) + dz,
        blockId('planks'),
      );
    }
  }
  const { inventory } = runtime;
  for (const held of [inventory.hands.left, inventory.hands.right]) {
    if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
      throw new Error('Fixture hand did not empty');
    }
  }
  const id = inventory.registerVehicle(
    { blueprint, placementKey: 'fixture.sites', origin: [spawn[0] + 1, spawn[1], spawn[2] + 3], facing: 'n' },
    absent,
  );
  return { runtime, id };
};

/** A place and everything that rests on it, which a build lacks together. */
const without = (blueprint: string, place: string): string[] => {
  const gone = new Set([place]);
  const { fittings } = registry.vehicleBlueprints.get(blueprint)!;
  let before = 0;
  while (gone.size > before) {
    before = gone.size;
    for (const { id, supportedBy } of fittings) {
      if (supportedBy.some((support) => gone.has(support))) {
        gone.add(id);
      }
    }
  }
  return [...gone];
};

const listed = (runtime: Runtime, id: number) =>
  listedVehicle(runtime.inventory, id, { crafting: runtime.session.crafting }).sites;
const siteOf = (runtime: Runtime, id: number, fittingId: string) =>
  listed(runtime, id).find((site) => site.id === fittingId)!;
const placed = (runtime: Runtime, type: string, condition = 1): Item => {
  const item = runtime.inventory.create(type, 1, condition);
  const [x, y, z] = runtime.inventory.dropFeet()!;
  // A pile holds only so much, so a second large part goes down on the next cell.
  if (![0, -1, -2].some((dz) => runtime.inventory.add(item, { kind: 'pile', pos: [x, y, z + dz] }))) {
    throw new Error(`Fixture ${type} did not fit`);
  }
  return item;
};
const vehicleOf = (runtime: Runtime, id: number) => runtime.inventory.vehicles.get(id)!;
const serviceAt = (id: number, siteId: string, placement: VehicleWorkPlacement) => ({
  kind: 'vehicle' as const,
  vehicleId: id,
  site: { id: siteId, ...copyVehicleWorkPlacement(placement) },
});

/** A legal place for an add-on plate, and the plate to go there. */
const addOn = (runtime: Runtime, id: number) => {
  const plate = placed(runtime, plateType);
  const placement = legalAddonPlacements(registry, plate, vehicleOf(runtime, id))
    .flatMap(({ cells }) => cells)
    .find((cell) => {
      const target = serviceAt(id, 'plate', cell);
      const option = runtime.session.crafting.previewPartService({ target, operation: 'fit', itemUid: plate.uid });
      return option !== undefined && option.refusal === undefined;
    });
  return { plate, placement: placement! };
};
const run = (runtime: Runtime, seconds: number) => runtime.sim.scheduler.advance(seconds);

describe("a vehicle's work sites", () => {
  it('list a marked place for every part a status line names as missing, on every build', () => {
    let named = 0;
    for (const { id: blueprint, fittings } of registry.vehicleBlueprints.values()) {
      for (const fitting of fittings.filter(({ id, drive }) => drive !== undefined || id === 'engine')) {
        const { runtime, id } = stage(without(blueprint, fitting.id), blueprint);
        const missing = missingForDrive(registry, vehicleOf(runtime, id));
        const sites = listed(runtime, id);
        for (const place of [...(missing?.shared ?? []), ...(missing?.alternatives ?? [])]) {
          const site = sites.find((entry) => entry.id === place.id);
          expect([blueprint, place.id, site?.fault !== undefined]).toEqual([blueprint, place.id, true]);
          named += 1;
        }
      }
    }
    expect(named).toBeGreaterThan(0);
  });

  it('say why an empty place with no work offers nothing', () => {
    // The engine rests on its mount, so a car short of the mount lacks a place no work fills.
    const { runtime, id } = stage(without('hatchback', 'engine_mount'), 'hatchback');
    const mount = siteOf(runtime, id, 'engine_mount');
    expect(mount.kept).toBe(true);
    expect(mount.services).toEqual([]);
    expect(mount.blocked).toBeDefined();
  });

  it('say a missing engine takes lifting gear', () => {
    const { runtime, id } = stage(without('saloon', 'engine'), 'saloon');
    const [first] = siteOf(runtime, id, 'engine').services;
    expect(first!.row.reason).toBe(coreMessage(registry, 'partNeedsLifting'));
  });

  it('say a heavy empty place takes lifting gear also when a spare that cannot go there is in reach', () => {
    const { runtime, id } = stage(without('fire_engine', 'gearbox'), 'fire_engine');
    const wrong = placed(runtime, 'gearbox_transaxle');

    const [first, ...others] = siteOf(runtime, id, 'gearbox').services;
    expect(first!.row.reason).toBe(coreMessage(registry, 'partNeedsLifting'));
    expect(others).toMatchObject([{ start: { itemUid: wrong.uid } }]);
    expect(others[0]!.row.reason).toBeDefined();
  });

  it('offer the fit of a loose gearbox at the empty place of a car that lacks its own', () => {
    const { runtime, id } = stage(without('saloon', 'gearbox'), 'saloon');
    const spare = placed(runtime, 'gearbox_transaxle');
    placed(runtime, 'scissor_jack');
    placed(runtime, 'wrench');

    const [fit] = siteOf(runtime, id, 'gearbox').services;
    expect(fit!.row.reason).toBeUndefined();
    expect(fit!.start).toMatchObject({ operation: 'fit', itemUid: spare.uid });
  });

  it('send each service for the vehicle, place and spare they show, offering only spares that fit the mount', () => {
    const { runtime, id } = stage(['front_wheel_near']);
    const spare = placed(runtime, 'wheel_205_55r16');
    placed(runtime, 'car_battery');
    const { sites } = vehicleOf(runtime, id);
    const site = (fittingId: string) => sites.find((entry) => entry.id === fittingId)!;

    expect(siteOf(runtime, id, 'front_wheel_near').part).toBeUndefined();
    expect(siteOf(runtime, id, 'front_wheel_near').services.map(({ start }) => start)).toEqual([
      {
        kind: 'craft.service-part',
        target: serviceAt(id, 'front_wheel_near', site('front_wheel_near')),
        operation: 'fit',
        itemUid: spare.uid,
      },
    ]);
    const fitted = vehicleOf(runtime, id).fittings.find(({ id: fitting }) => fitting === 'rear_wheel_near')!.item;
    expect(siteOf(runtime, id, 'rear_wheel_near').part?.itemUid).toBe(fitted.uid);
    expect(siteOf(runtime, id, 'rear_wheel_near').services.map(({ start }) => start)).toEqual([
      {
        kind: 'craft.service-part',
        target: serviceAt(id, 'rear_wheel_near', site('rear_wheel_near')),
        operation: 'remove',
      },
    ]);
  });

  it('refuse an empty site with no spare in reach, with no command to send', () => {
    const { runtime, id } = stage(['front_wheel_near']);
    const { services } = siteOf(runtime, id, 'front_wheel_near');
    expect(services).toHaveLength(1);
    expect(services[0]!.start).toBeUndefined();
    expect(services[0]!.row.reason).toBeDefined();
  });

  it('list after the spares that fit one near miss of each type that does the same job, with its refusal', () => {
    const { runtime, id } = stage(['front_wheel_near']);
    const worn = placed(runtime, 'wheel_205_55r16', 0.2);
    const sound = placed(runtime, 'wheel_205_55r16');
    placed(runtime, 'wheel_205r16', 0.2);
    const foreign = placed(runtime, 'wheel_205r16');
    placed(runtime, 'car_battery');
    placed(runtime, 'scissor_jack');
    placed(runtime, 'wrench');

    const site = siteOf(runtime, id, 'front_wheel_near');
    expect(site.services.map(({ start }) => start?.kind === 'craft.service-part' && start)).toMatchObject(
      [sound, worn, foreign].map(({ uid }) => ({ itemUid: uid })),
    );
    const [first, second, near] = site.services.map(({ row }) => row);
    expect(first!.reason).toBeUndefined();
    expect(second!.reason).toBeUndefined();
    expect(first!.part!.condition).not.toEqual(second!.part!.condition);
    const mount = (mountId: string) => registry.vehicleMounts.get(mountId)!.name;
    expect(near!.reason).toBe(
      coreMessage(registry, 'wrongMount', { part: mount('hub_5x165'), place: mount('hub_5x112') }),
    );
    // What the row refuses, the command refuses.
    const request = {
      target: serviceAt(
        id,
        'front_wheel_near',
        vehicleOf(runtime, id).sites.find((entry) => entry.id === 'front_wheel_near')!,
      ),
      operation: 'fit' as const,
      itemUid: foreign.uid,
    };
    expect(runtime.session.crafting.servicePart(request)).toBe(near!.reason);
  });

  it('give the wrong mount ahead of a refusal the player could change', () => {
    const { runtime, id } = stage(['front_wheel_near']);
    placed(runtime, 'wheel_205_55r16');
    placed(runtime, 'wheel_205r16');
    const held = runtime.inventory.create('wrench');
    expect(runtime.inventory.add(held, { kind: 'hand', side: 'right' })).toBe(true);

    const [fit, near] = siteOf(runtime, id, 'front_wheel_near').services.map(({ row }) => row);
    const handsFull = runtime.session.crafting.handsReason();
    expect(handsFull).toBeDefined();
    expect(fit!.reason).toEqual(handsFull);
    const mount = (mountId: string) => registry.vehicleMounts.get(mountId)!.name;
    expect(near!.reason).toBe(
      coreMessage(registry, 'wrongMount', { part: mount('hub_5x165'), place: mount('hub_5x112') }),
    );
  });

  it('list no near miss where the mount only holds things up', () => {
    // The brake parts rest on the strut, so a car without it lacks them too.
    const { runtime, id } = stage([
      'front_wheel_near',
      'front_wheel_brake_disc_near',
      'front_wheel_caliper_near',
      'front_strut_near',
    ]);
    placed(runtime, 'hatchback_rear_axle');
    placed(runtime, plateType);
    const { services } = siteOf(runtime, id, 'front_strut_near');
    expect(services.map(({ start }) => start)).toEqual([undefined]);
  });

  it('list a fitted add-on, which no authored site covers, with its removal', () => {
    // The factory cargo space takes the load floor the plate goes on.
    const { runtime, id } = stage(['bed_cargo'], 'light_tactical_vehicle');
    const { plate, placement } = addOn(runtime, id);
    const target = serviceAt(id, 'plate', placement);
    expect(runtime.session.crafting.servicePart({ target, operation: 'fit', itemUid: plate.uid })).toBeUndefined();
    run(runtime, jobSeconds + 1);

    const site = siteOf(runtime, id, 'plate');
    expect(site.part?.itemUid).toBe(plate.uid);
    expect(site.services.map(({ start }) => start)).toEqual([
      { kind: 'craft.service-part', target, operation: 'remove' },
    ]);
  });

  it('list a paused add-on fit with its Continue and Cancel', () => {
    const { runtime, id } = stage(['bed_cargo'], 'light_tactical_vehicle');
    const { plate, placement } = addOn(runtime, id);
    const target = serviceAt(id, 'plate', placement);
    expect(runtime.session.crafting.servicePart({ target, operation: 'fit', itemUid: plate.uid })).toBeUndefined();
    run(runtime, jobSeconds / 2);
    runtime.sim.actions.stop();
    const work = vehicleOf(runtime, id).work!;

    const [first] = listed(runtime, id);
    expect(first!.id).toBe('plate');
    expect(first!.services.map(({ start }) => start)).toEqual(
      ['continue', 'apart'].map((operation) => ({ kind: 'inventory.work', itemUid: work.uid, operation })),
    );
  });

  it('offer a tank no pour with a can in hand, and only Continue and Cancel while its removal is held', () => {
    const { runtime, id } = stage();
    const { inventory } = runtime;
    const can = inventory.create('jerry_can');
    const tankSite = () => siteOf(runtime, id, 'fuel_tank');
    const tank = vehicleOf(runtime, id).sites.find((site) => site.id === 'fuel_tank')!;

    expect(
      runtime.session.crafting.servicePart({ target: serviceAt(id, 'fuel_tank', tank), operation: 'remove' }),
    ).toBeUndefined();
    run(runtime, jobSeconds / 2);
    runtime.sim.actions.stop();
    expect(inventory.add(can, { kind: 'hand', side: 'right' })).toBe(true);

    expect(tankSite().services.map(({ row }) => row.kind)).toEqual(['continue', 'cancel']);

    expect(runtime.session.crafting.act(vehicleOf(runtime, id).work!.uid, 'apart')).toBeUndefined();
    expect(tankSite().services.filter(({ start }) => start?.kind === 'liquid.pour')).toEqual([]);
    expect(tankSite().kept).toBe(true);
  });
});
