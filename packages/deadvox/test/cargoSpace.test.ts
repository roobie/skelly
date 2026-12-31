import {
  buildRegistry,
  type ContentSource,
  loadVehicleBlueprint,
  type PlacedFitting,
  type VehicleFittingDef,
} from '@skelly/engine/content';
import {
  type CargoSpaceDef,
  cargoFitting,
  cargoGrid,
  cargoSpaceItem,
  fitIssue,
  placementRegion,
  snapBox,
} from '@skelly/engine/internal/core/cargoSpace.ts';
import { swapConsumable } from '@skelly/engine/internal/core/consumableSlot.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { footprint, restoreItem, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { legalAddonPlacements, placeFitting } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import type { VehicleInstance } from '@skelly/engine/internal/core/vehicleInstances.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { vehiclePartAlong } from '@skelly/engine/internal/core/vehiclePartRay.ts';
import { Inventory, type Item, ItemFactory, type ItemState, weightOf } from '@skelly/engine/inventory';
import { assembledBuild, copyVehicleWorkPlacement, projectVehicleParts } from '@skelly/engine/vehicles';
import { BlockEntities } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { baseRegistry } from './baseRegistry.ts';
import { fitCargo } from './cargoFitSupport.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { vehicleContent } from './fixtures/vehicleContent.ts';
import { scale } from './snapshotTestSupport.ts';
import { listedVehicle } from './vehicleSitesSupport.ts';

const fixtureSources = vehicleContent(baseSources);
const MOD = 'mods/cargo-fixture.json';
const OFF_FREE_FLOOR = /free floor/;
const ABOVE_CLEARANCE = /clearance/;
const INSIDE_HOLD = /inside cargo space box_cargo/;
const NO_LOAD_FLOOR = /load floor/;
const CARGO_STATE = /cargo space/i;

const base = buildRegistry(fixtureSources);
const { registry } = base;
const cell = registry.inventory.get(fixtureIds.player)!.cellMetres;
const openMetres = registry.items.get('cargo_space')!.vehicle!.addon!.openClearanceCells! * cell;
const addon = { requires: 'load_floor' as const, openClearanceCells: openMetres / cell };

const fittingsOf = (host: string): readonly PlacedFitting[] => loadVehicleBlueprint(registry, host).fittings;
const defOf = (host: string, id: string): VehicleFittingDef =>
  registry.vehicleBlueprints.get(host)!.fittings.find((fitting) => fitting.id === id)!;
const without = (fittings: readonly PlacedFitting[], ...ids: string[]) =>
  fittings.filter(({ id }) => !ids.includes(id));
const loadFloorOf = (fittings: readonly PlacedFitting[]): PlacedFitting =>
  fittings.find(({ capabilities }) => capabilities.includes('load_floor'))!;

/** `host` parked at the origin, without the parts `absent` names. */
const parked = (host: string, absent: readonly string[] = [], content = registry) => {
  const inventory = new Inventory(content, undefined, new BlockEntities(content, 1));
  const id = inventory.registerVehicle(
    { blueprint: host, placementKey: 'cargo-fixture', origin: [0, 0, 0], facing: 'n' },
    [...absent],
  );
  return { inventory, id };
};
type Parked = ReturnType<typeof parked>;
const partsOf = ({ inventory, id }: Parked) =>
  projectVehicleParts(inventory.registry, id, inventory.vehicles.get(id)!, blockSize);
const partOf = (build: Parked, fittingId: string) => partsOf(build).find((part) => part.fittingId === fittingId)!;

/** A cell's plan in vehicle metres, from its `cellKey`, snapped as cargo standing on `floor` is. */
const cellPlan = (key: string, floor?: PlacedFitting): ModelBox => {
  const [i, k] = key.split(',').map(Number) as [number, number];
  return snapBox(floor?.lattice, { min: [i * cell, 0, k * cell], max: [(i + 1) * cell, 0, (k + 1) * cell] });
};
const tolerance = 1e-6;
const { blockSize } = scale;
const planInside = (inner: ModelBox, outer: ModelBox): boolean =>
  [0, 2].every(
    (axis) => inner.min[axis]! >= outer.min[axis]! - tolerance && inner.max[axis]! <= outer.max[axis]! + tolerance,
  );
const planOverlaps = (a: ModelBox, b: ModelBox): boolean =>
  [0, 2].every((axis) => a.min[axis]! < b.max[axis]! - tolerance && b.min[axis]! < a.max[axis]! - tolerance);

/** A cargo space one cell across on cell `key` of `floor`, `height` cells tall. */
const probe = (floor: string, top: number, key: string, height = 1): PlacedFitting => {
  const { min } = cellPlan(key);
  return placeFitting(registry, {
    id: 'probe',
    part: 'cargo_space',
    at: [min[0] + cell / 2, top, min[2] + cell / 2],
    supportedBy: [floor],
    cargo: [1, height, 1],
  });
};

describe('cargo space', () => {
  it('lists add-ons by their required support word, excluding occupied cells and excessive height', () => {
    const models = new Map(registry.models);
    const items = new Map(registry.items);
    const prototype = items.get('car_battery')!;
    const model = models.get(prototype.model!)!;
    for (const [id, capabilities, min, max] of [
      ['fixture_floor', ['load_floor'], [0, 0, 0], [4 * cell, cell, 3 * cell]],
      ['fixture_obstacle', ['structure'], [cell, cell, cell], [2 * cell, 2 * cell, 2 * cell]],
    ] as const) {
      models.set(id, {
        ...model,
        id,
        parts: {
          body: { massKg: 1, centreOfMass: [0, 0, 0], voxelGrain: cell, collision: [{ min: [...min], max: [...max] }] },
        },
      });
      items.set(id, {
        ...prototype,
        id,
        model: id,
        vehicle: { ...prototype.vehicle!, capabilities: [...capabilities] },
      });
    }
    const fixture = { ...registry, models, items };
    const factory = new ItemFactory();
    const floor = {
      id: 'floor',
      at: [0, 0, 0] as [number, number, number],
      supportedBy: [],
      item: factory.create(fixture, 'fixture_floor'),
    };
    const obstacle = {
      ...floor,
      id: 'obstacle',
      item: factory.create(fixture, 'fixture_obstacle'),
      supportedBy: ['floor'],
    };
    const vehicle: VehicleInstance = {
      blueprint: 'fixture',
      placementKey: 'fixture',
      origin: [0, 0, 0],
      facing: 'n',
      sites: [],
      fittings: [floor, obstacle],
    };
    const cargo = cargoSpaceItem(factory, fixture, 'cargo_space', [2, 1, 1]);
    const before = snapshotItem(cargo);
    const listed = legalAddonPlacements(fixture, cargo, vehicle);
    expect(listed.map(({ support }) => support)).toEqual(['floor']);
    const { cells } = listed[0]!;
    expect(cells.length).toBeGreaterThan(0);
    expect(cells).toContainEqual({ at: [cell, cell, cell / 2], supportedBy: ['floor'] });
    expect(cells).not.toContainEqual({ at: [cell, cell, 1.5 * cell], supportedBy: ['floor'] });
    const present = [floor, obstacle].map((fitting) => placeFitting(fixture, { ...fitting, part: fitting.item.type }));
    for (const placement of cells) {
      expect(
        fitIssue(present, placeFitting(fixture, cargoFitting(cargo, { id: 'probe', ...placement })), cell),
      ).toBeUndefined();
    }
    const tall = cargoSpaceItem(factory, fixture, 'cargo_space', [2, Math.ceil(openMetres / cell) + 1, 1]);
    expect(legalAddonPlacements(fixture, tall, vehicle)[0]!.cells).toEqual([]);
    expect(legalAddonPlacements(fixture, factory.create(fixture, 'car_battery'), vehicle)).toEqual([]);
    expect(snapshotItem(cargo)).toEqual(before);
    const wrongSupport = cargoFitting(cargo, { id: 'probe', ...cells[0]!, supportedBy: ['floor', 'obstacle'] });
    expect(fitIssue(present, placeFitting(fixture, wrongSupport), cell)).toMatch(NO_LOAD_FLOOR);

    items.set('fixture_addon', {
      ...prototype,
      id: 'fixture_addon',
      model: 'fixture_obstacle',
      vehicle: { ...prototype.vehicle!, addon: { requires: 'load_floor' } },
    });
    const addonItem = factory.create(fixture, 'fixture_addon');
    const addonPlacements = legalAddonPlacements(fixture, addonItem, vehicle);
    expect(addonPlacements.map(({ support }) => support)).toEqual(['floor']);
    expect(addonPlacements[0]!.cells.length).toBeGreaterThan(0);
    for (const placement of addonPlacements[0]!.cells) {
      const candidate = placeFitting(fixture, { id: 'addon', part: addonItem.type, ...placement });
      expect(fitIssue(present, candidate, cell)).toBeUndefined();
    }
  });
  it('loads factory cargo spaces with no content issues', () => {
    expect(base.issues).toEqual([]);
    expect(['pickup', 'box_van'].every((host) => fittingsOf(host).some(({ cargo }) => cargo))).toBe(true);
  });

  it('keeps the free floor inside a bare load floor’s own edges', () => {
    for (const host of ['pickup', 'box_van']) {
      const floor = loadFloorOf(fittingsOf(host));
      const free = placementRegion([floor], floor.id, cell, addon)!;
      expect(free.clearance.size).toBeGreaterThan(0);
      for (const key of free.clearance.keys()) {
        expect(floor.collision.some((box) => planInside(cellPlan(key, floor), box))).toBe(true);
      }
    }
  });

  it('takes out the floor under the pickup’s wheel tubs', () => {
    const fittings = without(fittingsOf('pickup'), 'bed_cargo');
    const floor = loadFloorOf(fittings);
    const free = placementRegion(fittings, floor.id, cell, addon)!;
    const tubs = fittings
      .filter(({ id }) => id.startsWith('bed_side'))
      .flatMap(({ collision }) => collision)
      .filter((box) => box.min[1] < free.plane && box.max[1] > free.plane)
      .filter((box) => floor.collision.some((face) => planOverlaps(box, face)));
    expect(tubs.length).toBeGreaterThan(0);
    expect(free.clearance.size).toBeGreaterThan(0);
    for (const key of free.clearance.keys()) {
      expect(tubs.some((tub) => planOverlaps(cellPlan(key, floor), tub))).toBe(false);
    }
  });

  it('gives two cargo spaces of one footprint and different heights equal grids', () => {
    const factory = defOf('box_van', 'box_cargo');
    const [x, y, z] = factory.cargo!;
    const low = placeFitting(registry, { ...factory, cargo: [x, 1, z] });
    const high = placeFitting(registry, { ...factory, cargo: [x, y, z] });
    expect(y).toBeGreaterThan(1);
    expect(high.cargo!.grid).toEqual(low.cargo!.grid);
  });

  describe('once fitted is reserved room', () => {
    const holds = ['pickup', 'box_van'].map((host) => {
      const hold = fittingsOf(host).find(({ cargo }) => cargo)!;
      return { host, hold: hold.id, floor: hold.supportedBy[0]! };
    });

    it('adds nothing to what bodies, sight, light, sound or combat meet, and is not drawn', () => {
      for (const { host, hold } of holds) {
        const [fitted, bare] = [parked(host), parked(host, [hold])];
        for (const channel of [undefined, 'sight', 'light', 'sound', 'combat'] as const) {
          const met = ({ inventory, id }: typeof fitted) =>
            VehicleOccupancy.of(registry, inventory.vehicles, cell, channel).cellsOf(id).map(String).sort();
          expect(met(fitted).length).toBeGreaterThan(0);
          expect(met(fitted), `${host} ${channel}`).toEqual(met(bare));
        }
        expect(partOf(fitted, hold).model).toBeUndefined();
      }
    });

    it('lets a body fall through it onto the load floor, and aim reach what is behind', () => {
      for (const { host, hold, floor } of holds) {
        const build = parked(host);
        const { min, max } = partOf(build, hold).reserved!;
        const [x, z] = [(min[0] + max[0]) / 2, (min[2] + max[2]) / 2];
        const half = cell / 2;
        const top = max[1] - half - tolerance;
        const swept = VehicleOccupancy.of(registry, build.inventory.vehicles, cell).sweepHulls(
          { centre: [x, top, z], half: [half, half, half], yaw: 0 },
          [0, min[1] - max[1], 0],
        );
        expect(swept.penetrating).toEqual([]);
        expect(swept.hit?.id.fittingId).toBe(floor);
        const aimed = vehiclePartAlong(partsOf(build), {
          origin: [x, max[1] - tolerance, z],
          direction: [0, -1, 0],
          maxDistanceMetres: max[1] - min[1] + cell,
        });
        expect(aimed?.fittingId).toBe(floor);
      }
    });

    it('keeps its place in Work on, and keeps the floor under it from coming off', () => {
      for (const { host, hold, floor } of holds) {
        // No factory floor can be worked off, so this one is given that work; the base content also has the
        // interface text the Work on screen needs.
        const whole = baseRegistry();
        const { fittings, ...blueprint } = whole.vehicleBlueprints.get(host)!;
        const type = fittings.find((fitting) => fitting.id === floor)!.part;
        const item = whole.items.get(type)!;
        const mount = item.vehicle!.mount ?? 'fixture_floor';
        const timeGameMinutes = simToGameSeconds(BASE_CLOCK, simSeconds(1));
        const service = { mount, timeGameMinutes, qualities: {} };
        const content = {
          ...whole,
          items: new Map(whole.items).set(type, { ...item, vehicle: { ...item.vehicle!, mount } }),
          vehicleBlueprints: new Map(whole.vehicleBlueprints).set(host, {
            ...blueprint,
            fittings: fittings.map((fitting) => (fitting.id === floor ? { ...fitting, service } : fitting)),
          }),
        };
        // Everything else on the floor is left off, so only the cargo space rests on it.
        const beside = fittings.filter((fitting) => fitting.id !== hold && fitting.supportedBy.includes(floor));
        const gone = new Set(beside.map((fitting) => fitting.id));
        for (const { id, supportedBy } of fittings) {
          if (supportedBy.some((support) => gone.has(support))) {
            gone.add(id);
          }
        }
        const build = parked(host, [...gone], content);
        const vehicle = build.inventory.vehicles.get(build.id)!;
        expect(listedVehicle(build.inventory, build.id).sites.find((site) => site.id === hold)!.anchor).toBeDefined();
        const under = vehicle.fittings.find((fitting) => fitting.id === floor)!;
        expect(
          build.inventory.vehicleTransfer({
            kind: 'remove',
            vehicleId: build.id,
            fittingId: floor,
            itemUid: under.item.uid,
            placement: copyVehicleWorkPlacement(under),
            output: { kind: 'pile', pos: [0, 0, 0] },
          }),
        ).toBe(coreMessage(content, 'partSupportsOthers'));
      }
    });
  });

  it('refuses a cargo space outside the free floor or above its clearance', () => {
    const present = without(fittingsOf('box_van'), 'box_cargo');
    const floor = loadFloorOf(present);
    const free = placementRegion(present, floor.id, cell, addon)!;
    const [key, clearance] = [...free.clearance].find(([at]) => {
      const [i, k] = at.split(',').map(Number) as [number, number];
      return !free.clearance.has(`${i + 1},${k}`);
    })!;
    const [i, k] = key.split(',').map(Number) as [number, number];
    expect(fitIssue(present, probe(floor.id, free.plane, key), cell)).toBeUndefined();
    expect(fitIssue(present, probe(floor.id, free.plane, `${i + 1},${k}`), cell)).toMatch(OFF_FREE_FLOOR);
    const tooTall = Math.ceil(clearance / cell) + 1;
    expect(fitIssue(present, probe(floor.id, free.plane, key, tooTall), cell)).toMatch(ABOVE_CLEARANCE);
  });

  describe('refuses overlap both ways', () => {
    const fittings = fittingsOf('box_van');
    const hold = defOf('box_van', 'box_cargo');
    const battery = (at: readonly [number, number, number]) =>
      placeFitting(registry, { id: 'battery', part: 'car_battery', at: [...at], supportedBy: ['box_floor'] });
    const inside = battery(hold.at);

    it('refuses a part fitted into a fitted cargo space', () => {
      const above = battery([
        hold.at[0],
        Math.max(...fittings.flatMap(({ collision }) => collision.map(({ max }) => max[1]))),
        hold.at[2],
      ]);
      expect(fitIssue(fittings, above, cell)).toBeUndefined();
      expect(fitIssue(fittings, inside, cell)).toMatch(INSIDE_HOLD);
    });

    it('refuses a cargo space fitted through a part', () => {
      const present = without(fittings, 'box_cargo');
      const cargo = fittings.find(({ id }) => id === 'box_cargo')!;
      expect(fitIssue(present, cargo, cell)).toBeUndefined();
      expect(fitIssue([...present, inside], cargo, cell)).toMatch(OFF_FREE_FLOOR);
    });
  });

  it('keeps a fitted cargo space valid when a wall beside it comes off', () => {
    const fittings = fittingsOf('pickup');
    const hold = fittings.find(({ cargo }) => cargo)!;
    const wall = fittings.find(({ id }) => id.startsWith('bed_side'))!;
    expect(fitIssue(without(fittings, hold.id, wall.id), hold, cell)).toBeUndefined();
  });

  it('keeps a filled cargo space’s size and contents through save, salvage and refitting', () => {
    const factory = new ItemFactory();
    const fitted = defOf('box_van', 'box_cargo');
    const salvaged = cargoSpaceItem(factory, registry, fitted.part, fitted.cargo!);
    salvaged.pockets![0]!.push({ item: factory.create(registry, 'car_battery'), x: 0, y: 0, rotated: false });
    const saved = JSON.parse(JSON.stringify(snapshotItem(salvaged))) as ItemState;
    const restored = restoreItem(registry, saved);
    expect(restored.cargo).toEqual(fitted.cargo);
    expect(restored.pockets).toEqual(salvaged.pockets);
    const refitted = placeFitting(registry, cargoFitting(restored, fitted));
    expect(refitted.cargo).toEqual(placeFitting(registry, fitted).cargo);
    expect(fitIssue(without(fittingsOf('box_van'), fitted.id), refitted, cell)).toBeUndefined();
  });

  it('fits a cargo space that fills its bed after the drawn faces round inward', () => {
    // A bed authored on whole cells and drawn on a lattice that does not nest with them: every drawn face lies
    // inside its authored face, so a block of the bed's own cells fits only once it snaps onto that lattice.
    const lattice = { grain: 1 / 32, origin: [0, 0, 0] as const };
    const fixture = (id: string, box: ModelBox, extra: Partial<PlacedFitting> = {}): PlacedFitting => ({
      id,
      part: id,
      capabilities: [],
      supportedBy: [],
      massKg: 1,
      centreOfMass: [0, 0, 0],
      collision: [snapBox(lattice, box)],
      pieces: [],
      modelParts: [],
      datums: {},
      lattice,
      ...extra,
    });
    const floor = fixture('floor', { min: [-0.2, 0, -0.1], max: [0.2, 0.2, 0.1] }, { capabilities: ['load_floor'] });
    const wall = fixture('wall', { min: [0.2, 0.2, -0.1], max: [0.25, 0.5, 0.1] }, { supportedBy: ['floor'] });
    // Placed cargo is its cells; `cargoSpace.ts` snaps it.
    const cargo = (cells: [number, number, number], x: number): PlacedFitting => {
      const { lattice: _, ...hold } = fixture('hold', { min: [0, 0, 0], max: [0, 0, 0] });
      return {
        ...hold,
        collision: [],
        reserved: { min: [x, 0.2, -0.1], max: [x + cells[0] * 0.1, 0.2 + cells[1] * 0.1, 0.1] },
        supportedBy: ['floor'],
        addon: { requires: 'load_floor', openClearanceCells: 20 },
        cargo: { cells, grid: cargoGrid(cells, { handlingSimSeconds: 1 } as CargoSpaceDef) },
      };
    };
    expect(wall.collision[0]!.min[0]).toBeLessThan(0.2);
    expect(fitIssue([floor, wall], cargo([4, 2, 2], -0.2), 0.1)).toBeUndefined();
    expect(fitIssue([floor, cargo([4, 2, 2], -0.2)], wall, 0.1)).toBeUndefined();
    expect(fitIssue([floor, wall], cargo([4, 2, 2], -0.1), 0.1)).toMatch(OFF_FREE_FLOOR);
  });

  it('refuses a cargo space resting on a part that is not a load floor', () => {
    const cart = (support: string) => ({
      vehicleBlueprints: [
        {
          id: 'fixture_cart',
          name: 'Cart',
          fittings: [
            { ...defOf('box_van', 'box_floor'), id: 'base', part: support },
            { ...defOf('box_van', 'box_cargo'), supportedBy: ['base'] },
          ],
        },
      ],
    });
    const withMod = (data: object) => buildRegistry([...fixtureSources, { source: MOD, data } satisfies ContentSource]);
    expect(withMod(cart('box_van_floor')).issues).toEqual([]);
    const refused = withMod(cart('box_van_side'));
    expect(
      refused.issues.some(({ path, message }) => path.endsWith('.fittings[1]') && NO_LOAD_FLOOR.test(message)),
    ).toBe(true);
    expect(refused.registry.vehicleBlueprints.has('fixture_cart')).toBe(false);
  });
});

describe('a cargo space off its vehicle', () => {
  const whole = baseRegistry();
  const items = new Map(whole.items);
  const handLimit = items.get('cargo_space')!.vehicle!.cargoSpace!.handLimitKg;
  const gear = [...whole.items.values()].find((def) => def.stack !== undefined && !def.vehicle)!;
  const vessel = [...whole.items.values()].find(
    (def) => def.vessel?.pour && def.vessel.initialContents?.kind === 'filled',
  )!;
  const pocket = [...whole.items.values()]
    .flatMap(({ container }) => container?.pockets ?? [])
    .find(({ layout }) => layout === 'grid')!;
  const thing = {
    id: 'fixture_thing',
    name: 'Thing',
    category: 'misc' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    workInProgress: false,
  };
  items.set('fixture_pebble', { ...thing, id: 'fixture_pebble', weight: 1 });
  items.set('fixture_rock', { ...thing, id: 'fixture_rock', weight: handLimit * 1000 + 1 });
  items.set('fixture_case', {
    ...thing,
    id: 'fixture_case',
    size: [2, 2],
    container: { rigid: true, pockets: [{ ...pocket, grid: [2, 2] }] },
  });
  // Roomy enough for a loaded space, so that only what it is keeps one out.
  const { loadedSize } = items.get('cargo_space')!.vehicle!.cargoSpace!;
  items.set('fixture_crate', {
    ...thing,
    id: 'fixture_crate',
    container: { rigid: true, pockets: [{ ...pocket, grid: [...loadedSize] }] },
  });
  const content = { ...whole, items };
  const text = (key: Parameters<typeof coreMessage>[1]) => coreMessage(content, key);

  const ground = (z = 0) => ({ kind: 'pile' as const, pos: [20, 0, z] as [number, number, number] });
  const inside = (owner: Item, at = 0) => ({ kind: 'pocket' as const, owner, pocket: at });
  const make = (inventory: Inventory, type: string, at: Parameters<Inventory['add']>[1] = ground(4), count = 1) => {
    const item = inventory.create(type, count);
    if (!inventory.add(item, at)) {
      throw new Error(`Fixture ${type} did not fit`);
    }
    return item;
  };
  /** A cargo space fitted to a van, and the transfers that take it off and put it back. */
  const fitted = () => {
    const van = parked('box_van', ['box_cargo'], content);
    const { inventory, id } = van;
    const space = fitCargo(inventory, id, [8, 4, 8]);
    const {
      item: _,
      id: fittingId,
      ...placement
    } = inventory.vehicles.get(id)!.fittings.find((f) => f.item === space)!;
    const transfer = { vehicleId: id, fittingId, itemUid: space.uid, placement };
    const takeOff = () => inventory.vehicleTransfer({ ...transfer, kind: 'remove', output: ground() });
    const putOn = () => inventory.vehicleTransfer({ ...transfer, kind: 'install' });
    return { ...van, space, takeOff, putOn };
  };
  /** One taken off with `load` in it. */
  const loose = (load = 'fixture_pebble') => {
    const van = fitted();
    const held = make(van.inventory, load, inside(van.space));
    const refused = van.takeOff();
    if (refused) {
      throw new Error(`The cargo space would not come off: ${refused}`);
    }
    return { ...van, held };
  };

  it('takes nothing in by any route, nor into what it holds', () => {
    const van = fitted();
    const { inventory, space } = van;
    const bag = make(inventory, 'fixture_case', inside(space));
    const stack = make(inventory, gear.id, inside(space));
    const empty = make(inventory, vessel.id, inside(space));
    empty.liquidContents = { kind: 'empty' };
    const light = make(inventory, 'flashlight', inside(space));
    expect(van.takeOff()).toBeUndefined();
    const before = snapshotItem(space);

    const onGround = make(inventory, 'fixture_pebble');
    const inHand = make(inventory, 'fixture_pebble', { kind: 'hand', side: 'left' });
    const more = make(inventory, gear.id);
    const full = make(inventory, vessel.id);
    const battery = make(inventory, 'aa_battery', { kind: 'hand', side: 'right' });
    const routes: [string, () => boolean][] = [
      ['add', () => inventory.add(inventory.create('fixture_pebble'), inside(space))],
      ['move from the ground', () => inventory.move(onGround, inside(space)).ok],
      ['stow from a hand', () => inventory.move(inHand, inside(space)).ok],
      ['join a stack', () => inventory.move(more, { ...inside(space), ontoUid: stack.uid }).ok],
      ['pour into a vessel it holds', () => inventory.planLiquidTransfer(full.uid, empty.uid).ok],
      ['add to a bag it holds', () => inventory.add(inventory.create('fixture_pebble'), inside(bag))],
      ['move into a bag it holds', () => inventory.move(onGround, inside(bag)).ok],
      ['swap a battery into what it holds', () => !swapConsumable(inventory, light, battery, () => ground(4))],
    ];
    for (const [route, gotIn] of routes) {
      expect(gotIn(), route).toBe(false);
    }
    expect(snapshotItem(space)).toEqual(before);
  });

  it('keeps its grid and contents loaded, and is a small empty thing once the last comes out', () => {
    const van = fitted();
    const { inventory, space } = van;
    const small = () => footprint(content, inventory.create('cargo_space'), false);
    make(inventory, 'fixture_pebble', inside(space));
    const filled = snapshotItem(space);
    expect(van.takeOff()).toBeUndefined();
    expect(snapshotItem(space)).toEqual(filled);
    expect(footprint(content, space, false)).not.toEqual(small());

    expect(inventory.move(space.pockets![0]![0]!.item, ground(4)).ok).toBe(true);
    expect([space.cargo, space.pockets]).toEqual([undefined, undefined]);
    expect(footprint(content, space, false)).toEqual(small());
    expect(inventory.move(space, inside(make(inventory, 'fixture_case'))).ok).toBe(true);

    const emptied = fitted();
    expect(emptied.takeOff()).toBeUndefined();
    expect([emptied.space.cargo, emptied.space.pockets]).toEqual([undefined, undefined]);
  });

  it('is carried in both hands, stows nowhere and keeps its contents while held', () => {
    const { inventory, space, held } = loose();
    const other = make(inventory, 'fixture_pebble', { kind: 'hand', side: 'left' });
    const refusedFor = (reason: Parameters<typeof coreMessage>[1]) => ({ ok: false, reason: text(reason) });
    expect(inventory.move(space, { kind: 'hand', side: 'right' })).toEqual(refusedFor('needsBothHands'));
    expect(inventory.move(other, ground(4)).ok).toBe(true);
    expect(inventory.move(space, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(inventory.move(other, { kind: 'hand', side: 'left' })).toEqual({
      ok: false,
      reason: coreMessage(content, 'otherNeedsBothHands', { item: inventory.name(space).toLowerCase() }),
    });
    expect(inventory.move(held, ground(4))).toEqual(refusedFor('setLoadDown'));
    expect(inventory.consume(held)).toBe(false);
    expect(inventory.planAdd(space, inside(make(inventory, 'fixture_crate')))).toEqual(refusedFor('loadNotStowed'));
  });

  it('takes longer to handle loaded than empty', () => {
    const { inventory, space } = loose();
    const empty = make(inventory, 'cargo_space', ground(8));
    const taking = (item: Item) =>
      inventory.handlingTime(item, inventory.locate(item)!, { kind: 'hand', side: 'right' });
    expect(taking(space)).toBeGreaterThan(taking(empty));
  });

  it('is refused off the vehicle, in the hands and back onto one while too heavy', () => {
    const van = fitted();
    const { inventory, id, space } = van;
    const rock = make(inventory, 'fixture_rock', inside(space));
    expect(van.takeOff()).toBe(text('loadTooHeavy'));
    expect(inventory.vehicles.get(id)!.fittings.some(({ item }) => item === space)).toBe(true);
    expect(inventory.move(rock, ground(4)).ok).toBe(true);

    // A loose one is over the limit only where content lowers it under what a saved load already weighs.
    const lowered = loose();
    const def = items.get('cargo_space')!;
    const cargoSpace = { ...def.vehicle!.cargoSpace!, handLimitKg: Number.MIN_VALUE };
    items.set('cargo_space', { ...def, vehicle: { ...def.vehicle!, cargoSpace } });
    try {
      const hand = { kind: 'hand' as const, side: 'right' as const };
      expect(lowered.inventory.move(lowered.space, hand)).toEqual({ ok: false, reason: text('loadTooHeavy') });
      expect(lowered.putOn()).toBe(text('loadTooHeavy'));
      expect(lowered.inventory.move(lowered.space, ground(8)).ok).toBe(true);
    } finally {
      items.set('cargo_space', def);
    }
  });

  it('restores loaded in the hands and on the ground, and refuses a state it can’t be in', () => {
    const restore = (parkedVan: Parked, saved = parkedVan.inventory.snapshotState()) =>
      Inventory.restoreState(content, structuredClone(saved), undefined, {
        vehicles: parkedVan.inventory.vehicles.saveState(0),
      });
    const van = loose();
    const { inventory, space } = van;
    const roundTrip = () => expect(snapshotItem(restore(van).itemByUid(space.uid)!)).toEqual(snapshotItem(space));
    roundTrip();
    expect(inventory.move(space, { kind: 'hand', side: 'right' }).ok).toBe(true);
    roundTrip();

    // The same space, written where or how it can't be.
    const spareCase = inventory.create('fixture_crate');
    const state = structuredClone(inventory.snapshotState());
    const bag = structuredClone(snapshotItem(spareCase));
    bag.pockets![0]!.push({ item: structuredClone(state.hands.right!), x: 0, y: 0, rotated: false });
    expect(() => restore(van, { ...state, hands: { right: bag } }), 'loaded in a pocket').toThrow(CARGO_STATE);
    state.hands.right!.pockets![0] = [];
    expect(() => restore(van, state), 'empty with a size').toThrow(CARGO_STATE);
  });
});

describe('loose load mass', () => {
  // The whole base: its items hold things and its troop carrier has lockers, and a refused load has its text.
  const whole = baseRegistry();
  const kg = (item: Item) => weightOf(whole, item) / 1000;
  const build = ({ inventory, id }: Parked) => assembledBuild(whole, inventory.vehicles.get(id)!);
  /** The box van without its factory space, so each case fits one of its own. */
  const bare = () => parked('box_van', ['box_cargo'], whole);
  const put = (inventory: Inventory, owner: Item, item: Item, pocket = 0): Item => {
    if (!inventory.add(item, { kind: 'pocket', owner, pocket })) {
      throw new Error(`${item.type} does not go into ${owner.type}`);
    }
    return item;
  };

  it('adds what a cargo space holds, nested contents once, and moves the centre toward it', () => {
    const van = bare();
    const space = fitCargo(van.inventory, van.id, [8, 4, 8]);
    const empty = build(van);
    expect(empty.loads).toEqual([]);

    // Filled before it goes in, with the first rigid container that takes a bandage: a filled soft bag nests nowhere.
    const bandage = van.inventory.create('bandage', 1);
    const bagType = [...whole.items.values()].find(
      (def) =>
        !def.vehicle &&
        def.container?.rigid === true &&
        van.inventory.planAdd(bandage, { kind: 'pocket', owner: van.inventory.create(def.id, 1), pocket: 0 }).ok,
    )!.id;
    const bag = van.inventory.create(bagType, 1);
    const bagAlone = kg(bag);
    put(van.inventory, bag, bandage);
    expect(kg(bag)).toBeGreaterThan(bagAlone);
    put(van.inventory, space, bag);
    const loaded = build(van);

    expect(loaded.massKg).toBeCloseTo(empty.massKg + kg(bag), 9);
    const [load] = loaded.loads;
    for (const axis of [0, 1, 2]) {
      expect(loaded.centreOfMass[axis]).toBeCloseTo(
        empty.centreOfMass[axis]! + ((load!.centreOfMass[axis]! - empty.centreOfMass[axis]!) * kg(bag)) / loaded.massKg,
        9,
      );
    }
    const room = loaded.fittings.find(({ id }) => id === 'fixture_cargo')!.reserved!;
    for (const axis of [0, 2]) {
      expect(load!.centreOfMass[axis]).toBeCloseTo((room.min[axis]! + room.max[axis]!) / 2, 9);
    }
  });

  it('lays a cargo space’s load low on its floor however high its roof clears', () => {
    const stockedUnder = (height: number) => {
      const van = bare();
      const space = fitCargo(van.inventory, van.id, [2, height, 2]);
      put(van.inventory, space, van.inventory.create('bandage', 1));
      return build(van);
    };
    const low = stockedUnder(1);
    expect(stockedUnder(8).loads).toEqual(low.loads);
    const [, floor] = low.fittings.find(({ id }) => id === 'fixture_cargo')!.reserved!.min;
    const [load] = low.loads;
    expect(load!.centreOfMass[1]).toBeGreaterThan(floor);
    expect(load!.centreOfMass[1]).toBeLessThanOrEqual(floor + cell);
  });

  it('adds what a fitted container holds outside its slots at that part’s own mass centre', () => {
    const loose = (type: string) =>
      whole.items.get(type)?.container?.pockets.findIndex(({ slot }) => slot === undefined) ?? -1;
    const lockers = [...whole.vehicleBlueprints.values()].flatMap((blueprint) =>
      blueprint.fittings.flatMap((each) => (loose(each.part) < 0 ? [] : [[blueprint.id, each.id] as const])),
    );
    /** The first of them that takes a bandage, parked, with the bandage in. */
    const stocked = () => {
      for (const [host, fittingId] of lockers) {
        const truck = parked(host, [], whole);
        const locker = truck.inventory.vehicles.get(truck.id)!.fittings.find(({ id }) => id === fittingId)!.item;
        const before = build(truck);
        const item = truck.inventory.create('bandage', 1);
        if (truck.inventory.add(item, { kind: 'pocket', owner: locker, pocket: loose(locker.type) })) {
          return { fittingId, before, after: build(truck), item };
        }
      }
      throw new Error('No fitted container takes a bandage');
    };
    const { fittingId, before, after, item } = stocked();

    expect(after.massKg).toBeCloseTo(before.massKg + kg(item), 9);
    const part = after.fittings.find(({ id }) => id === fittingId)!;
    expect(after.loads).toContainEqual({ massKg: kg(item), centreOfMass: part.centreOfMass, collision: [] });
  });
});
