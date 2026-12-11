import { buildRegistry } from '@skelly/engine/content';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { drawInitialFill, loadOutFillStreamId } from '@skelly/engine/internal/core/fill.ts';
import { Rng } from '@skelly/engine/internal/core/random.ts';
import { Inventory, ItemFactory, useOption } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { BlockEntities, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import {
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  formatVersion,
  registry,
} from './snapshotTestSupport.ts';

/** A blueprint with a fitting that comes stowed and is closed away behind another. */
const [blueprint, locker] = [...registry.vehicleBlueprints.values()].flatMap((candidate) =>
  candidate.fittings.filter(({ stowed, behind }) => stowed && behind).map((fitting) => [candidate, fitting] as const),
)[0]!;

/** The locker part's pocket for slot `id`. */
const pocketOf = (id: string) =>
  registry.items.get(locker.part)!.container!.pockets.findIndex((pocket) => pocket.slot === id);
/** The locker's first stowed slot and the item type it comes holding. */
const [stowedSlot, stowedType] = Object.entries(locker.stowed!)[0]!;

const spawned = () => {
  const inventory = new Inventory(registry);
  const vehicleId = inventory.registerVehicle({
    blueprint: blueprint.id,
    placementKey: 'fixture.lockers',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const fitting = (id: string) => inventory.vehicles.get(vehicleId)!.fittings.find((candidate) => candidate.id === id)!;
  const stowedItem = () => fitting(locker.id).item.pockets![pocketOf(stowedSlot)]![0]!.item;
  return { inventory, vehicleId, fitting, stowedItem };
};

describe('vehicle lockers', () => {
  it('spawn each slot of a load-out holding its item', () => {
    const { fitting } = spawned();
    for (const def of blueprint.fittings.filter(({ stowed }) => stowed)) {
      const { item } = fitting(def.id);
      for (const [slot, type] of Object.entries(def.stowed!)) {
        expect(item.pockets![pocketOf(slot)]!.map((placed) => placed.item.type)).toEqual([type]);
      }
    }
  });

  it('refuse their contents while the closure is shut and give them up once it is open', () => {
    const { inventory, vehicleId, stowedItem } = spawned();
    const item = stowedItem();
    expect(inventory.move(item, { kind: 'hand', side: 'right' })).toMatchObject({
      ok: false,
      reason: coreMessage(registry, 'shutAway'),
    });
    inventory.vehicles.setOpen(registry, vehicleId, locker.behind!, true);
    expect(inventory.move(item, { kind: 'hand', side: 'right' }).ok).toBe(true);
  });

  it('refuse their contents on a vehicle out of reach', () => {
    const { inventory, vehicleId, stowedItem } = spawned();
    inventory.vehicles.setOpen(registry, vehicleId, locker.behind!, true);
    inventory.canReachVehicle = () => false;
    expect(inventory.move(stowedItem(), { kind: 'hand', side: 'right' })).toMatchObject({
      ok: false,
      reason: coreMessage(registry, 'tooFar'),
    });
  });

  it('keep their contents and what closes them away across a save', async () => {
    const runtime = createRuntime();
    const vehicleId = runtime.inventory.registerVehicle({
      blueprint: blueprint.id,
      placementKey: 'fixture.lockers',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const vehicle = createRuntime(decoded.snapshot).inventory.vehicles.get(vehicleId)!;
    const kept = vehicle.fittings.find(({ id }) => id === locker.id)!;
    expect(kept.behind).toBe(locker.behind);
    expect(vehicle.sites.find(({ id }) => id === locker.id)!.behind).toBe(locker.behind);
    expect(kept.item.pockets![pocketOf(stowedSlot)]!.map((placed) => placed.item.type)).toEqual([stowedType]);
  });
});

it('refuse a blueprint whose load-out a slot will not seat, or whose closure does not open', () => {
  const index = blueprint.fittings.indexOf(locker);
  const still = blueprint.fittings.find(({ part }) => !registry.items.get(part)?.vehicle?.opening)!;
  const [slot] = Object.keys(locker.stowed!);
  const fittings = blueprint.fittings.map((fitting) =>
    fitting === locker ? { ...fitting, stowed: { ...fitting.stowed, [slot!]: still.part }, behind: still.id } : fitting,
  );
  const { issues } = buildRegistry([
    ...baseContentSources(),
    { source: 'locker-fixture.json', data: { vehicleBlueprints: [{ ...blueprint, id: 'fixture_lockers', fittings }] } },
  ]);
  const paths = issues.filter(({ source }) => source === 'locker-fixture.json').map(({ path }) => path);
  expect(paths).toEqual(
    expect.arrayContaining([
      expect.stringContaining(`fittings[${index}].stowed.${slot}`),
      expect.stringContaining(`fittings[${index}].behind`),
    ]),
  );
});

describe('vehicle containers in reach', () => {
  const near = (blueprintId: string) => {
    const runtime = createRuntime();
    const vehicleId = runtime.inventory.registerVehicle({
      placementKey: `fixture.${blueprintId}`,
      blueprint: blueprintId,
      origin: [...runtime.player.body.pos] as Vec3,
      facing: 'n',
    });
    return { runtime, vehicle: runtime.inventory.vehicles.get(vehicleId)!, vehicleId };
  };

  it('list the troop carrier’s authored containers, but not the parts as loose items', () => {
    const { runtime, vehicle } = near('apc');
    const containers = vehicle.fittings.filter(({ item, behind }) => item.pockets && !behind).map(({ item }) => item);
    expect(containers).not.toEqual([]);
    const view = runtime.session.reach();
    expect(view.vehicleContainers.map(({ item }) => item)).toEqual(expect.arrayContaining(containers));
    expect(view.entries.some(({ item }) => containers.includes(item))).toBe(false);
  });

  it('list a locker only while its closure is open', () => {
    const { runtime, vehicle, vehicleId } = near(blueprint.id);
    const { item } = vehicle.fittings.find(({ id }) => id === locker.id)!;
    const listed = () => runtime.session.reach().vehicleContainers.some((container) => container.item === item);
    const stowed = () => item.pockets!.flat().map((placed) => placed.item);
    const reached = () =>
      stowed().every((held) => runtime.session.reach().entries.some((entry) => entry.item === held));
    expect(listed()).toBe(false);
    expect(reached()).toBe(false);
    runtime.inventory.vehicles.setOpen(registry, vehicleId, locker.behind!, true);
    expect(listed()).toBe(true);
    expect(reached()).toBe(true);
  });

  it('refuse using what is shut away as shut away, not as too far', () => {
    const { runtime, vehicle } = near(blueprint.id);
    const [held] = vehicle.fittings.find(({ id }) => id === locker.id)!.item.pockets!.flat();
    expect(useOption(held!.item, runtime.session.reach()).plan).toMatchObject({
      ok: false,
      reason: coreMessage(registry, 'shutAway'),
    });
  });
});

describe('a load-out vessel', () => {
  // Test-owned items that seat where the locker's first load-out item hangs: a can, stowed in its place with its own
  // spread, and a dry item that may not have one.
  const [slot, hung] = Object.entries(locker.stowed!)[0]!;
  const spread = [0.25, 0.75] as const;
  const capacityMicrolitres = 1_000_000;
  const can = {
    id: 'fixture_can',
    name: 'Fixture can',
    category: 'misc',
    model: registry.items.get(hung)!.model,
    size: registry.items.get(hung)!.size,
    description: 'A can the load-out tests own.',
    workInProgress: false,
    vessel: {
      capacityMicrolitres,
      accepts: 'any',
      initialContents: {
        kind: 'filled',
        liquid: [...registry.liquids.keys()][0],
        volumeMicrolitres: capacityMicrolitres,
      },
    },
  };
  const { vessel: _vessel, ...dryItem } = can;
  const dry = { ...dryItem, id: 'fixture_dry', name: 'Fixture rag', description: 'A dry item the load-out tests own.' };
  const index = blueprint.fittings.indexOf(locker);
  /** The blueprint with no load-out but the test's own, in the locker's slot. */
  const stowing = (
    id: string,
    load: { stowed: Record<string, string>; stowedFill: Record<string, typeof spread> },
  ) => ({
    ...blueprint,
    id,
    fittings: blueprint.fittings.map(({ stowed: _stowed, stowedFill: _stowedFill, ...each }) =>
      each.id === locker.id ? { ...each, ...load } : each,
    ),
  });
  const fixture = (vehicleBlueprints: object[]) => {
    const { registry: fixtureRegistry, issues } = buildRegistry([
      ...baseContentSources(),
      { source: 'load-out-fixture.json', data: { items: [can, dry], vehicleBlueprints } },
    ]);
    return { registry: fixtureRegistry, issues: issues.filter(({ source }) => source === 'load-out-fixture.json') };
  };
  const owned = fixture([stowing('fixture_load_out', { stowed: { [slot]: can.id }, stowedFill: { [slot]: spread } })]);
  if (owned.issues.length > 0) {
    throw new Error(`Load-out fixture is invalid: ${JSON.stringify(owned.issues)}`);
  }
  const built = (seed: number | undefined, placementKey = 'fixture.load-out') => {
    const inventory = new Inventory(owned.registry, undefined, new BlockEntities(owned.registry, seed));
    const vehicleId = inventory.registerVehicle({
      blueprint: 'fixture_load_out',
      placementKey,
      origin: [0, 0, 0],
      facing: 'n',
    });
    const pocket = owned.registry.items.get(locker.part)!.container!.pockets.findIndex((each) => each.slot === slot);
    const { item } = inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === locker.id)!;
    return item.pockets![pocket]![0]!.item;
  };
  /** A random source whose every draw is the one the test chooses. */
  class Drawn extends Rng {
    private readonly draw: number;
    constructor(draw: number) {
      super([0, 0, 0, 0]);
      this.draw = draw;
    }
    override next(): number {
      return this.draw;
    }
  }

  it('comes with the same fill each time one world builds the vehicle, within its spread', () => {
    const first = built(7).liquidContents;
    expect(built(7).liquidContents).toEqual(first);
    expect(first).toMatchObject({ kind: 'filled' });
    const { volumeMicrolitres } = first as { volumeMicrolitres: number };
    expect(volumeMicrolitres).toBeGreaterThanOrEqual(spread[0] * capacityMicrolitres);
    expect(volumeMicrolitres).toBeLessThanOrEqual(spread[1] * capacityMicrolitres);
  });

  it('takes its spread’s bounds from the lowest and highest draws, and an empty fill from a zero spread', () => {
    const fill = (range: readonly [number, number], draw: number) => {
      const item = new ItemFactory().create(owned.registry, can.id);
      drawInitialFill(owned.registry, item, range, new Drawn(draw));
      return item.liquidContents;
    };
    expect(fill(spread, 0)).toMatchObject({ volumeMicrolitres: spread[0] * capacityMicrolitres });
    expect(fill(spread, 1 - 2 ** -32)).toMatchObject({ volumeMicrolitres: spread[1] * capacityMicrolitres });
    expect(fill([0, 0], 0.5)).toEqual({ kind: 'empty' });
  });

  it('draws from a stream keyed by the world seed and its vehicle, fitting and slot', () => {
    const stream = vi.spyOn(Rng, 'stream').mockImplementation(() => new Drawn(0));
    try {
      expect(built(7, 'fixture.keyed').liquidContents).toMatchObject({
        volumeMicrolitres: spread[0] * capacityMicrolitres,
      });
      expect(stream.mock.calls).toContainEqual([7, loadOutFillStreamId('fixture.keyed', locker.id, slot)]);
    } finally {
      stream.mockRestore();
    }
    const ids = [
      loadOutFillStreamId('a', 'b', 'c'),
      loadOutFillStreamId('x', 'b', 'c'),
      loadOutFillStreamId('a', 'x', 'c'),
      loadOutFillStreamId('a', 'b', 'x'),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('is not built without a world seed to draw its fill from', () => {
    expect(() => built(undefined)).toThrow('world seed');
  });

  it('needs a fill spread, which only a vessel that comes holding liquid may have', () => {
    const { issues } = fixture([
      stowing('fixture_unspread', { stowed: { [slot]: can.id }, stowedFill: {} }),
      stowing('fixture_stray', { stowed: { [slot]: dry.id }, stowedFill: { [slot]: spread } }),
    ]);
    expect(issues.map(({ path }) => path)).toEqual(
      [0, 1].map((at) => `vehicleBlueprints[${at}].fittings[${index}].stowedFill.${slot}`),
    );
  });
});
