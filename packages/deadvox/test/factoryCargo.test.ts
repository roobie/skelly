import { itemContainer } from '@skelly/engine/internal/core/cargoSpace.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { registerLayoutVehicles, resolveLayoutVehicles } from '@skelly/engine/internal/core/layoutVehicles.ts';
import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { Inventory, type Item } from '@skelly/engine/inventory';
import { reachTuning } from '@skelly/engine/sim';
import { BlockEntities } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { blockId, createRuntime, registry, scale } from './snapshotTestSupport.ts';
import { listedVehicle, noService } from './vehicleSitesSupport.ts';

const base = baseRegistry();
const items = new Map(base.items).set('fixture_pebble', {
  id: 'fixture_pebble',
  name: 'Pebble',
  category: 'misc',
  weight: 1,
  size: [1, 1],
  workInProgress: false,
});
const content = { ...base, items };
const FACTORY = ['military_cargo_truck', 'light_tactical_vehicle'] as const;
/** The fitting both factory builds name their cargo space. */
const SPACE = 'bed_cargo';
const limit = reachTuning(registry).reachMetres;

const empty = () => new Inventory(content, undefined, new BlockEntities(content, 1));
const park = (inventory: Inventory, blueprint: string, x = 0) =>
  inventory.registerVehicle({
    blueprint,
    placementKey: `${blueprint}-${x}`,
    origin: [x, 0, 0],
    facing: 'n',
  });
const spaceOf = (inventory: Inventory, id: number) =>
  inventory.vehicles.get(id)!.fittings.find(({ item }) => item.cargo !== undefined)!;
const gridOf = (inventory: Inventory, item: Item) => itemContainer(inventory.registry, item)!.pockets[0]!.grid!;
const ground = (z = 0) => ({ kind: 'pile' as const, pos: [40, 0, z] as [number, number, number] });
const inside = (owner: Item) => ({ kind: 'pocket' as const, owner, pocket: 0 });
const make = (inventory: Inventory, type: string, at: Parameters<Inventory['add']>[1] = ground(6)) => {
  const item = inventory.create(type);
  if (!inventory.add(item, at)) {
    throw new Error(`Fixture ${type} did not fit`);
  }
  return item;
};
const restored = (inventory: Inventory) =>
  Inventory.restoreState(inventory.registry, structuredClone(inventory.snapshotState()), undefined, {
    vehicles: inventory.vehicles.saveState(0),
  });

/** Takes the cargo space off `id` and onto the ground. */
const takeOff = (inventory: Inventory, id: number, z = 0): Item => {
  const { item, id: fittingId, at, supportedBy } = spaceOf(inventory, id);
  const refused = inventory.vehicleTransfer({
    kind: 'remove',
    vehicleId: id,
    fittingId,
    itemUid: item.uid,
    placement: { at, supportedBy },
    output: ground(z),
  });
  if (refused) {
    throw new Error(`The cargo space would not come off: ${refused}`);
  }
  return item;
};
const loadFloors = (inventory: Inventory, id: number, item: Item) => inventory.cargoPlaces(id, item.uid);

describe('factory cargo spaces', () => {
  for (const host of FACTORY) {
    it(`gives the ${host} an empty space that takes an item in every corner of its floor, over a save`, () => {
      const inventory = empty();
      const space = spaceOf(inventory, park(inventory, host)).item;
      const grid = gridOf(inventory, space);
      expect(space.pockets!.flat()).toEqual([]);
      for (const x of [0, grid[0] - 1]) {
        for (const y of [0, grid[1] - 1]) {
          const pebble = make(inventory, 'fixture_pebble');
          expect(inventory.move(pebble, { ...inside(space), at: { x, y, rotated: false } }).ok).toBe(true);
        }
      }
      const beyond = make(inventory, 'fixture_pebble');
      expect(inventory.move(beyond, { ...inside(space), at: { x: grid[0], y: 0, rotated: false } }).ok).toBe(false);

      const after = restored(inventory).itemByUid(space.uid)!;
      expect(snapshotItem(after)).toEqual(snapshotItem(space));
      expect(gridOf(inventory, after)).toEqual(grid);
    });
  }

  it('moves a loaded space onto another vehicle with its floor, contents and places, under its roof', () => {
    const inventory = empty();
    const tactical = park(inventory, 'light_tactical_vehicle');
    const truck = park(inventory, 'military_cargo_truck', 12);
    const space = spaceOf(inventory, tactical).item;
    make(inventory, 'flashlight', inside(space));
    make(inventory, 'wrench', inside(space));
    const loaded = snapshotItem(space);
    const grid = gridOf(inventory, space);
    takeOff(inventory, tactical);
    takeOff(inventory, truck, 10);

    const [floor] = loadFloors(inventory, truck, space).filter(({ placement }) => placement);
    expect(
      inventory.vehicleTransfer({
        kind: 'install',
        vehicleId: truck,
        fittingId: floor!.id,
        itemUid: space.uid,
        placement: floor!.placement!,
      }),
    ).toBeUndefined();
    const fitted = spaceOf(inventory, truck).item;
    expect(fitted.uid).toBe(space.uid);
    expect(snapshotItem(fitted)).toEqual({ ...loaded, cargo: floor!.placement!.cargo });
    expect(gridOf(inventory, fitted)).toEqual(grid);
    const [width, height, depth] = fitted.cargo!;
    expect([width, depth]).toEqual([loaded.cargo![0], loaded.cargo![2]]);
    expect(height).not.toBe(loaded.cargo![1]);
    expect(snapshotItem(restored(inventory).itemByUid(space.uid)!)).toEqual(snapshotItem(fitted));
  });

  it('offers the tallest place on a floor whose first place is low, and the job commits that offer', () => {
    const runtime = createRuntime();
    const { inventory, player } = runtime;
    for (const held of [inventory.hands.left, inventory.hands.right]) {
      if (held && !inventory.move(held, { kind: 'pile', pos: inventory.dropFeet()! }).ok) {
        throw new Error('The hands would not empty');
      }
    }
    const id = inventory.registerVehicle(
      { blueprint: 'military_cargo_truck', placementKey: 'tallest', origin: [...player.body.pos], facing: 'n' },
      [SPACE],
    );
    inventory.vehicles.setOpen(inventory.registry, id, 'tailgate', true);
    // Ground under the work.
    const [ox, oy, oz] = player.body.pos.map(Math.floor) as [number, number, number];
    for (let dx = -16; dx <= 16; dx++) {
      for (let dz = -16; dz <= 16; dz++) {
        runtime.world.setBlock(ox + dx, oy - 1, oz + dz, blockId('planks'));
      }
    }
    /** A loaded space of the light tactical vehicle's footprint, `height` cells high. */
    const space = (height: number) => {
      const item = inventory.create('cargo_space');
      item.cargo = [14, height, 8];
      item.pockets = [[]];
      return item;
    };
    const load = space(20);
    make(inventory, 'wrench', inside(load));
    expect(inventory.add(load, { kind: 'hand', side: 'right' })).toBe(true);
    // Behind the lowered tailgate, within reach of the bed's floor.
    const s = scale.blockSize;
    const parts = runtime.session.vehicleParts.partsOf(id);
    const rear = Math.min(...parts.flatMap(({ boxes }) => boxes.map(({ min }) => min[0])));
    player.body.pos[0] = (rear - limit / 4) / s;

    const offer = runtime.session.crafting.vehicleCargoOffers(id).find(({ placement }) => placement)!;
    const [, offered] = offer.placement!.cargo;
    const legal = (height: number) =>
      legalAddonPlacements(inventory.registry, space(height), inventory.vehicles.get(id)!)
        .filter(({ support }) => support === offer.support)
        .flatMap(({ cells }) => cells.map(({ at }) => String(at)));
    const atOffered = legal(offered);
    expect(atOffered).not.toContain(legal(1)[0]);
    expect(legal(offered + 1)).toEqual([]);

    const marked = () =>
      listedVehicle(inventory, id, { crafting: runtime.session.crafting }).sites.find((site) => site.id === offer.id)!
        .anchor;
    const atOffer = marked();
    expect(atOffer).toBeDefined();
    expect(
      runtime.session.crafting.servicePart({
        target: { kind: 'vehicle', vehicleId: id, site: { id: offer.id, ...offer.placement! } },
        operation: 'fit',
        itemUid: load.uid,
      }),
    ).toBeUndefined();
    // The held job's mark keeps the size the offer drew, which the escrowed spare does not have yet.
    expect(marked()).toEqual(atOffer);
    const { work } = inventory.vehicles.get(id)!.work!;
    runtime.sim.scheduler.advance(work!.duration / runtime.sim.clock.ratio + 1);
    const fitted = inventory.vehicles.get(id)!.fittings.find(({ item }) => item.uid === load.uid)!;
    expect([fitted.item.cargo, fitted.at]).toEqual([offer.placement!.cargo, offer.placement!.at]);
  });

  it('keeps the places it worked out until the build changes, since the work list asks on every redraw', () => {
    const inventory = empty();
    const truck = park(inventory, 'military_cargo_truck');
    make(inventory, 'flashlight', inside(spaceOf(inventory, truck).item));
    const load = takeOff(inventory, truck);
    const places = loadFloors(inventory, truck, load);
    expect(places.some(({ placement }) => placement)).toBe(true);
    // The same list, not merely an equal one, shows no place was looked for again.
    expect(loadFloors(inventory, truck, load)).toBe(places);
    inventory.vehicles.setOpen(inventory.registry, truck, 'tailgate', true);
    expect(loadFloors(inventory, truck, load)).not.toBe(places);
  });

  it('refuses a floor too small for the load, in the list and as work', () => {
    const inventory = empty();
    const truck = park(inventory, 'military_cargo_truck');
    const tactical = park(inventory, 'light_tactical_vehicle', 12);
    const space = spaceOf(inventory, truck).item;
    make(inventory, 'flashlight', inside(space));
    takeOff(inventory, truck);
    const spot = spaceOf(inventory, tactical);
    takeOff(inventory, tactical, 10);

    const places = loadFloors(inventory, tactical, space);
    expect(places.length).toBeGreaterThan(0);
    expect(places.map(({ placement }) => placement)).toEqual(places.map(() => undefined));
    const { sites } = listedVehicle(inventory, tactical, {
      crafting: {
        ...noService,
        vehicleCargoOffers: (id) => loadFloors(inventory, id, space).map((place) => ({ ...place, itemUid: space.uid })),
      },
    });
    const rows = sites
      .filter(({ id }) => places.some((place) => place.id === id))
      .flatMap((site) => site.services ?? []);
    expect(rows.map(({ row, start }) => [row.reason, start])).toEqual(
      places.map(() => [coreMessage(base, 'noFloorRoom'), undefined]),
    );
    expect(
      inventory.vehicleTransfer({
        kind: 'install',
        vehicleId: tactical,
        fittingId: places[0]!.id,
        itemUid: space.uid,
        placement: { at: spot.at, supportedBy: spot.supportedBy },
      }),
    ).toBeDefined();
  });

  it('packs what a placement stocks once, not again after it is unpacked and saved', () => {
    const { vehicles } = resolveLayoutVehicles(
      content,
      [
        {
          blueprint: 'light_tactical_vehicle',
          placementKey: 'stocked',
          position: [0, 0, 0],
          facing: 'n',
          stock: { [SPACE]: [{ item: 'fixture_pebble' }] },
        },
      ],
      { blockSize: 0.5, seed: 1 },
    );
    const inventory = empty();
    registerLayoutVehicles(inventory, vehicles);
    const space = spaceOf(inventory, inventory.vehicles.idForPlacementKey('stocked')!).item;
    const [packed] = space.pockets![0]!;
    expect(packed?.item.type).toBe('fixture_pebble');
    expect(inventory.move(packed!.item, ground()).ok).toBe(true);

    const after = restored(inventory);
    registerLayoutVehicles(after, vehicles);
    expect(spaceOf(after, after.vehicles.idForPlacementKey('stocked')!).item.pockets!.flat()).toEqual([]);
  });

  it('offers no place for a space that has been emptied and so has no size', () => {
    const inventory = empty();
    const tactical = park(inventory, 'light_tactical_vehicle');
    const space = spaceOf(inventory, tactical).item;
    takeOff(inventory, tactical);
    expect(space.cargo).toBeUndefined();
    expect(loadFloors(inventory, tactical, space)).toEqual([]);
  });
});
