import type { EntitySpec } from '@skelly/engine/internal/core/blockEntities.ts';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { createColumnSupply } from '@skelly/engine/internal/core/columnSupply.ts';
import { commitRuin, planRuin, ruinFurniture } from '@skelly/engine/internal/core/furnitureMove.ts';
import { drainBurnLight, toggleLight } from '@skelly/engine/internal/core/lights.ts';
import { type ColumnSource, type FurnitureSpawn, SupplyFootprints } from '@skelly/engine/internal/core/site.ts';
import { gameSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { batteryEnergy, Inventory, PILE_GRID } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { CHUNK, createTerrainEvaluator, makeScale, toChunk, type Vec3 } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { FIXTURE_MATERIAL, fixtureLootPoint } from './economyFixtures.ts';
import { capture, createRuntime, encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const shelf: EntitySpec = { type: 'supply_fixture_shelf', pos: [CHUNK - 1, 2, 3], size: [3, 1, 1], facing: 'n' };
const second: EntitySpec = { ...shelf, pos: [CHUNK + 4, 2, 3] };
const loot = { type: 'supply_fixture_stock', count: 1, condition: 0.6 };
const cell = { type: 'supply_fixture_cell', count: 1, condition: 0.6 };
const chargerSpec: EntitySpec = { ...second, type: 'supply_fixture_charger', size: [1, 1, 1] };
const storePiece = 'supply_fixture_store_piece';
const storeSpec: EntitySpec = { ...second, type: storePiece };
const ground = {
  ...fixtureLootPoint({ kind: 'fixed', items: [{ item: loot.type, count: 1 }] }),
  id: 'supply_fixture_ground',
  channel: 'ground' as const,
  position: [CHUNK + 5, 2, 4] as Vec3,
  destination: [CHUNK + 5, 2, 4] as Vec3,
};
const registryFixture = () => {
  const registry = baseRegistry();
  registry.blockIds.set('supply_fixture_floor', registry.blocks.length);
  registry.blocks.push({
    id: 'supply_fixture_floor',
    name: 'Floor',
    material: FIXTURE_MATERIAL,
    solid: true,
    color: '#888888',
  });
  registry.blockMaterials.set(FIXTURE_MATERIAL, fixtureBlockMaterial('supply_fixture_floor'));
  registry.items.set(loot.type, {
    id: loot.type,
    name: 'Stock',
    category: 'material',
    size: [1, 1],
    weight: 1,
    workInProgress: false,
  });
  registry.furniture.set(shelf.type, {
    id: shelf.type,
    name: 'Shelf',
    size: shelf.size,
    color: '#888888',
    massKg: 1,
    breach: { minimumStrength: 1, durability: 8 },
    material: FIXTURE_MATERIAL,
    container: { pockets: [{ grid: [4, 2], handlingSimSeconds: simSeconds(0.1) }] },
  });
  registry.items.set(cell.type, {
    ...registry.items.get(loot.type)!,
    id: cell.type,
    category: 'battery',
    // Ten microjoules, so half a charge is an exact five.
    consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 10 } },
  });
  registry.furniture.set(chargerSpec.type, {
    ...registry.furniture.get(shelf.type)!,
    id: chargerSpec.type,
    size: chargerSpec.size,
    container: {
      pockets: [{ grid: [1, 1], handlingSimSeconds: simSeconds(0.1) }],
      accepts: [cell.type],
      maxCount: 1,
    },
    charger: { pocket: 0, efficiency: 1 },
    power: { device: 'supply_fixture_load', fuelLitres: 0, enabled: true },
  });
  registry.furniture.set(storePiece, {
    ...registry.furniture.get(shelf.type)!,
    id: storePiece,
    power: { device: 'supply_fixture_store', fuelLitres: 0, enabled: true },
  });
  registry.powerDevices.set('supply_fixture_load', {
    id: 'supply_fixture_load',
    kind: 'consumer',
    priority: 2,
    demandWatts: 4,
  });
  registry.powerDevices.set('supply_fixture_store', {
    id: 'supply_fixture_store',
    kind: 'battery',
    priority: 0,
    capacityWh: 10,
    chargeEfficiency: 0.9,
    dischargeEfficiency: 0.9,
  });
  return registry;
};
const fixture = () => {
  const registry = registryFixture();
  const inventory = new Inventory(registry);
  const consumed = new Set<string>();
  const owner = createColumnSupply({ inventory, consumed, seed: 7, blockSize: 0.5, kind: 'live' });
  const spawns: FurnitureSpawn[] = [
    { spec: shelf, loot: [loot], fixedCount: 1, surfaceLoot: [{ ...loot, condition: 0.8 }], wear: 0.25 },
    { spec: second, loot: [loot], fixedCount: 1, wear: 0.5 },
  ];
  const footprints = new SupplyFootprints(
    spawns.map(({ spec }) => spec),
    [ground],
  );
  const source: ColumnSource = {
    furnitureIn: (cx, cz) => spawns.filter(({ spec }) => toChunk(spec.pos[0]) === cx && toChunk(spec.pos[2]) === cz),
    lootPointsIn: (cx, cz) => (toChunk(ground.destination[0]) === cx && cz === 0 ? [ground] : []),
    supplySourcesIn: (area) => footprints.in(area),
    actorsIn: () => [],
  };
  return { registry, inventory, consumed, owner, source };
};
const owners = (inventory: Inventory) => ({
  state: inventory.snapshotState(),
  version: inventory.version,
  entityVersion: inventory.entities.version,
  standing: inventory.entities.standing,
});
const region = { x0: CHUNK, x1: CHUNK + 1, z0: 3, z1: 4 };

describe('authored supply projection', () => {
  it('saves an empty supplied column independently of unchanged terrain and never supplies it again', async () => {
    const runtime = createRuntime();
    const column = [17, 23] as const;
    const empty = {
      furnitureIn: vi.fn(() => []),
      lootPointsIn: () => [],
      actorsIn: () => [],
      supplySourcesIn: () => [],
    };
    runtime.session.onColumn(...column, empty);
    expect(empty.furnitureIn).toHaveBeenCalled();
    const saved = capture(runtime);
    const key = column.join(',');
    expect(saved.world.rolledColumns).toContain(key);
    expect(saved.world.columns.some(({ cx, cz }) => cx === column[0] && cz === column[1])).toBe(false);
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup: () => true });
    const restored = createRuntime(decoded.snapshot);
    empty.furnitureIn.mockClear();
    restored.session.onColumn(...column, empty);
    expect(empty.furnitureIn).not.toHaveBeenCalled();
    expect(capture(restored).world.rolledColumns).toContain(key);
  });

  it('closes a border footprint and projects all contents, wear, surfaces and ground without live writes', () => {
    const { inventory, consumed, owner, source } = fixture();
    const before = owners(inventory);
    expect(source.supplySourcesIn(region)).toEqual([[0, 0]]);
    const projection = owner.project(source);
    expect(projection.read(region)).toBe(true);
    const piece = projection.entity(projection.handle(0, 0, 0))!;
    expect(piece.pos).toEqual(shelf.pos);
    expect(piece.damage).toBe(2);
    expect(piece.pockets?.[0]?.[0]?.item).toMatchObject(loot);
    expect([...projection.inventory.piles.values()].map(({ items }) => items[0]!.item.condition)).toEqual([0.8, 1]);
    expect(projection.inventory.entities.at(...second.pos)).toBeDefined();
    expect(projection.read(region)).toBe(false);
    expect(owners(inventory)).toEqual(before);
    expect([...consumed]).toEqual([]);
  });

  it('discards speculative changes and allocations on refusal, then arrival generates the original supply once', () => {
    const refused = fixture();
    const supplied = fixture();
    supplied.owner.arrive(0, 0, supplied.source);
    supplied.owner.arrive(1, 0, supplied.source);
    const before = owners(refused.inventory);
    const projection = refused.owner.project(refused.source);
    projection.read(region);
    const piece = projection.entity(projection.handle(0, 0, 0))!;
    expect(piece.pockets?.[0]).toHaveLength(1);
    // Discard a private candidate, including an allocation a rejected planner made.
    projection.inventory.entities.destroy(piece);
    projection.inventory.create(loot.type);
    expect(owners(refused.inventory)).toEqual(before);
    expect([...refused.consumed]).toEqual([]);
    refused.owner.arrive(0, 0, refused.source);
    refused.owner.arrive(1, 0, refused.source);
    const state = refused.inventory.snapshotState();
    refused.owner.arrive(0, 0, refused.source);
    expect(refused.inventory.snapshotState()).toEqual(state);
    expect(state).toEqual(supplied.inventory.snapshotState());
  });

  it('refuses the same no-room ruin before or after supply arrival without consuming speculative keys', () => {
    const runs = [false, true].map((arriveFirst) => {
      const f = fixture();
      const large = 'supply_fixture_large_stock';
      const itemSize: [number, number] = [PILE_GRID.w + 1, PILE_GRID.h + 1];
      f.registry.items.set(large, { ...f.registry.items.get(loot.type)!, id: large, size: itemSize });
      const spec = { ...shelf, size: [10, 10, 1] as Vec3 };
      f.registry.furniture.set(shelf.type, {
        ...f.registry.furniture.get(shelf.type)!,
        size: spec.size,
        container: { pockets: [{ grid: itemSize, handlingSimSeconds: simSeconds(0.1) }] },
      });
      const source: ColumnSource = {
        ...f.source,
        furnitureIn: (cx, cz) =>
          cx === 0 && cz === 0 ? [{ spec, loot: [{ ...loot, type: large }], fixedCount: 1 }] : [],
        supplySourcesIn: (area) => new SupplyFootprints([spec], [ground]).in(area),
      };
      if (arriveFirst) {
        f.owner.arrive(0, 0, source);
        f.owner.arrive(1, 0, source);
      }
      const before = owners(f.inventory);
      const keysBefore = [...f.consumed];
      const projection = f.owner.project(source);
      projection.readColumn(1, 0);
      const piece = projection.inventory.entities.at(...spec.pos);
      const admitted =
        piece === undefined ||
        ruinFurniture(
          {
            inventory: projection.inventory,
            terrainSolid: (_x, y) => y < spec.pos[1],
            blockSize: 0.5,
            player: { pos: [-30, 2, 0], vel: [0, 0, 0], halfWidth: 0.4, height: 3.6, onGround: true },
            others: [],
            stamina: 100,
          },
          piece,
        ) !== undefined;
      expect(owners(f.inventory)).toEqual(before);
      expect([...f.consumed]).toEqual(keysBefore);
      expect(admitted).toBe(false);
      f.owner.arrive(0, 0, source);
      f.owner.arrive(1, 0, source);
      return f.inventory.snapshotState();
    });
    expect(runs[0]).toEqual(runs[1]);
  });

  it('arrival publishes only its column, and a column a live pile refuses publishes nothing', () => {
    const { registry, inventory, consumed, owner, source } = fixture();
    const filler = 'supply_fixture_filler';
    registry.items.set(filler, { ...registry.items.get(loot.type)!, id: filler, size: [PILE_GRID.w, PILE_GRID.h] });
    expect(inventory.add(inventory.create(filler), { kind: 'pile', pos: ground.destination })).toBe(true);
    const before = owners(inventory);
    // Column 1 furnishes its shelf before its ground loot meets the full pile.
    expect(() => owner.arrive(1, 0, source)).toThrow('does not fit in its pile');
    expect(owners(inventory)).toEqual(before);
    expect([...consumed]).toEqual([]);
    owner.arrive(0, 0, source);
    expect(inventory.entities.at(...shelf.pos)).toBeDefined();
    expect(inventory.entities.at(...second.pos)).toBeUndefined();
    expect([...consumed]).toEqual(['0,0']);
  });

  describe('found state', () => {
    // The second shelf's place holds a charger whose half-charged cell was authored charging.
    const withFoundJob = (source: ColumnSource): ColumnSource => ({
      ...source,
      furnitureIn: (cx, cz) =>
        source
          .furnitureIn(cx, cz)
          .map((spawn) =>
            spawn.spec === second
              ? { ...spawn, spec: chargerSpec, loot: [{ ...cell, charge: 0.5, charging: true }] }
              : spawn,
          ),
    });
    // The second shelf's place holds a storage battery authored holding half its capacity.
    const withFoundBattery = (source: ColumnSource): ColumnSource => ({
      ...source,
      furnitureIn: (cx, cz) =>
        source
          .furnitureIn(cx, cz)
          .map((spawn) => (spawn.spec === second ? { ...spawn, spec: storeSpec, loot: [], stored: 0.5 } : spawn)),
    });
    const found = () => ({ job: vi.fn(), stored: vi.fn() });

    it('starts the job once for the piece whose stock asked for it, however many times its column is visited', () => {
      const { registry, inventory, owner, source } = fixture();
      const state = found();
      owner.bindFound(state);
      const supply = withFoundJob(source);
      owner.arrive(0, 0, supply);
      owner.arrive(1, 0, supply);
      owner.arrive(1, 0, supply);
      const charger = inventory.entities.at(...second.pos)!;
      expect(state.job.mock.calls).toEqual([[charger]]);
      expect(batteryEnergy(registry, charger.pockets![0]![0]!.item), 'the authored half charge is exact').toBe(5);
    });

    it('starts the job at an early publication, never in the scratch view, and neither drops nor repeats it at the later arrival', () => {
      const { inventory, consumed, owner, source } = fixture();
      const state = found();
      owner.bindFound(state);
      const supply = withFoundJob(source);
      const projection = owner.project(supply);
      projection.include(0, 0);
      projection.include(1, 0);
      expect(state.job).not.toHaveBeenCalled();
      projection.publish(projection.revision, () => undefined);
      const published = inventory.entities.at(...second.pos);
      expect(published).toBeDefined();
      expect(state.job.mock.calls).toEqual([[published]]);
      expect([...consumed]).toContain('1,0');
      owner.arrive(1, 0, supply);
      expect(state.job.mock.calls).toEqual([[published]]);
      expect(inventory.entities.at(...second.pos)).toBe(published);
    });

    it('tells the owner a battery share before its piece is furnished, and once however many times its column is visited', () => {
      const { inventory, owner, source } = fixture();
      const state = found();
      state.stored.mockImplementation(() => expect(inventory.entities.at(...second.pos)).toBeUndefined());
      owner.bindFound(state);
      const supply = withFoundBattery(source);
      owner.arrive(1, 0, supply);
      owner.arrive(1, 0, supply);
      expect(state.stored.mock.calls).toEqual([[storeSpec, 0.5]]);
    });

    it('refuses an unbound live supply holding a found battery before it changes anything', () => {
      const { inventory, consumed, owner, source } = fixture();
      const before = owners(inventory);
      expect(() => owner.arrive(1, 0, withFoundBattery(source))).toThrow('no owner');
      expect(owners(inventory)).toEqual(before);
      expect([...consumed]).toEqual([]);
    });

    it('refuses an unbound live supply before it changes anything', () => {
      const { inventory, consumed, owner, source } = fixture();
      const before = owners(inventory);
      expect(() => owner.arrive(1, 0, withFoundJob(source))).toThrow('no owner');
      expect(owners(inventory)).toEqual(before);
      expect([...consumed]).toEqual([]);
    });

    it('refuses a published batch whose later column holds the only found job before the first column installs', () => {
      const { inventory, consumed, owner, source } = fixture();
      const projection = owner.project(withFoundJob(source));
      projection.include(0, 0);
      projection.include(1, 0);
      const before = owners(inventory);
      const ensure = vi.fn();
      expect(() => projection.publish(projection.revision, ensure)).toThrow('no owner');
      expect(ensure).not.toHaveBeenCalled();
      expect(owners(inventory)).toEqual(before);
      expect([...consumed]).toEqual([]);
    });

    it('starts no job and tells no share for a supply that only fills an inventory', () => {
      const registry = registryFixture();
      const inventory = new Inventory(registry);
      const owner = createColumnSupply({ inventory, consumed: new Set(), seed: 7, blockSize: 0.5, kind: 'inventory' });
      const state = found();
      owner.bindFound(state);
      const { source } = fixture();
      // Both kinds of found state are on offer: a charging cell in column 1 and a part-charged battery in column 0.
      const supply = withFoundJob({
        ...source,
        furnitureIn: (cx, cz) =>
          source
            .furnitureIn(cx, cz)
            .map((spawn) =>
              spawn.spec === shelf ? { ...spawn, spec: { ...shelf, type: storePiece }, loot: [], stored: 0.5 } : spawn,
            ),
      });
      owner.arrive(0, 0, supply);
      owner.arrive(1, 0, supply);
      expect(inventory.entities.at(...shelf.pos)?.type).toBe(storePiece);
      expect(inventory.entities.at(...second.pos)?.type).toBe(chargerSpec.type);
      expect(state.job).not.toHaveBeenCalled();
      expect(state.stored).not.toHaveBeenCalled();
    });
  });

  it('rebuilds closure in source order and resolves stable entity and item handles to eventual owners', () => {
    const { inventory, owner, source } = fixture();
    const existing = inventory.furnish({ ...shelf, pos: [-4, 2, 3] }, [loot])!;
    const alias = existing.pockets![0]![0]!.item;
    const projection = owner.project(source);
    projection.include(1, 0);
    const handle = projection.handle(1, 0, 0);
    const itemHandle = projection.itemHandle(1, 0, 0);
    const firstUid = projection.entity(handle)!.uid;
    const earlierRevision = projection.revision;
    expect(projection.include(0, 0)).toBe(true);
    expect(() => projection.publish(earlierRevision, () => undefined)).toThrow('Supply closure changed');
    expect(projection.entity(handle)!.uid).not.toBe(firstUid);
    const expected = projection.inventory.snapshotState();
    const expectedItem = projection.item(itemHandle)!;
    const ensure = vi.fn();
    projection.publish(projection.revision, ensure, (live) => {
      expect(projection.entity(handle, live)).toBe(live.entities.at(...second.pos));
      expect(projection.item(itemHandle, live)).toBe(live.itemByUid(expectedItem.uid));
    });
    expect(ensure.mock.calls).toEqual([
      [0, 0],
      [1, 0],
    ]);
    expect(inventory.snapshotState()).toEqual(expected);
    expect(inventory.entities.byUid(existing.uid)).toBe(existing);
    expect(inventory.itemByUid(alias.uid)).toBe(alias);
    expect(existing.pockets![0]![0]!.item).toBe(alias);
  });

  it('matches the existing add refusal on collision without allocating contents, surface loot or wear', () => {
    const outcomes = [false, true].map((arriveFirst) => {
      const { inventory, consumed, owner, source } = fixture();
      const occupant = inventory.furnish(shelf, [{ ...loot, condition: 0.3 }])!;
      const before = owners(inventory);
      if (arriveFirst) {
        owner.arrive(0, 0, source);
      }
      const projection = owner.project(source);
      projection.include(0, 0);
      expect(projection.entity(projection.handle(0, 0, 0))).toBeUndefined();
      expect(owners(inventory)).toEqual(before);
      projection.publish(projection.revision, () => undefined);
      owner.arrive(0, 0, source);
      expect(inventory.entities.byUid(occupant.uid)).toBe(occupant);
      expect(inventory.piles.size).toBe(0);
      expect(inventory.factory.next).toBe(before.state.nextItemUid);
      expect(inventory.entities.next).toBe(before.state.entities.nextUid);
      expect(occupant.damage).toBeUndefined();
      expect([...consumed]).toEqual(['0,0']);
      return inventory.snapshotState();
    });
    expect(outcomes[0]).toEqual(outcomes[1]);
  });

  it('rejects stale publication before installing or allocating and leaves generation errors isolated', () => {
    const { inventory, consumed, owner, source } = fixture();
    const projection = owner.project(source);
    projection.include(0, 0);
    inventory.furnish({ ...shelf, pos: [-4, 2, 3] });
    const before = owners(inventory);
    const ensure = vi.fn();
    expect(() => projection.publish(projection.revision, ensure)).toThrow('Stale supply projection');
    expect(ensure).not.toHaveBeenCalled();
    expect(owners(inventory)).toEqual(before);
    const invalid = owner.project({
      ...source,
      furnitureIn: () => [
        {
          spec: shelf,
          loot: [{ ...loot, type: 'supply_fixture_missing' }],
          fixedCount: 1,
        },
      ],
    });
    expect(() => invalid.include(0, 0)).toThrow();
    expect(() => invalid.include(0, 0)).toThrow();
    expect(owners(inventory)).toEqual(before);
    expect([...consumed]).toEqual([]);
  });

  it('rejects publication after an owned light burns, before installing columns or applying the plan', () => {
    const { inventory, registry, owner, source } = fixture();
    const type = 'supply_fixture_light';
    registry.items.set(type, {
      ...registry.items.get(loot.type)!,
      id: type,
      light: { radius: 1, seenFrom: 1, color: '#ffffff', intensity: 1, burnTimeGameHours: gameSeconds(1) },
    });
    const light = inventory.create(type);
    expect(inventory.add(light, { kind: 'pile', pos: [-4, 2, 3] })).toBe(true);
    expect(toggleLight(registry, light, 0)).toBeUndefined();
    const projection = owner.project(source);
    projection.include(0, 0);
    expect(drainBurnLight(light, light.burnRemainingGameSeconds! / 2)).toBe(false);
    const before = owners(inventory);
    const ensure = vi.fn();
    const apply = vi.fn(() => undefined);
    expect(() => projection.publish(projection.revision, ensure, apply)).toThrow('Stale supply projection');
    expect(ensure).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(owners(inventory)).toEqual(before);
  });

  it('publishes an emptied source and empty keys, saves before arrival and never resurrects them', async () => {
    const { registry, source } = fixture();
    const runtime = createRuntime(undefined, false, [[8, 8]], { registry });
    const floor = registry.blockIds.get('supply_fixture_floor')!;
    const canonical = new CanonicalTerrain(
      runtime.world,
      createTerrainEvaluator({
        site: { kind: 'natural' },
        structures: [],
        seed: 7,
        scale: makeScale(0.5),
        blocks: { grass: floor, dirt: floor, rock: floor, sand: floor, water: floor },
        shape: {
          minHeightMetres: 0.5,
          maxHeightMetres: 0.5,
          beachBelowMetres: 0,
          dirtDepthMetres: 1,
          featureSizeMetres: 1,
          octaves: 1,
        },
      }),
    );
    const projection = runtime.session.projectSupply(source);
    projection.read(region);
    projection.include(2, 0);
    const handle = projection.handle(0, 0, 0);
    const planned = projection.entity(handle)!;
    const contentUid = planned.pockets![0]![0]!.item.uid;
    const context = {
      inventory: projection.inventory,
      terrainSolid: (x: number, y: number, z: number) => registry.blocks[canonical.getBlock(x, y, z)]!.solid,
      blockSize: 0.5,
      player: runtime.session.body,
      others: [],
      stamina: 100,
    };
    const plan = planRuin(context, [planned]);
    expect(plan).toBeDefined();
    projection.publish(
      projection.revision,
      (cx, cz) => canonical.ensureColumn(cx, cz),
      (live) => {
        commitRuin({ ...context, inventory: live }, plan!);
      },
    );
    const saved = capture(runtime);
    expect(saved.world.rolledColumns).toEqual(expect.arrayContaining(['0,0', '1,0', '2,0']));
    const bytes = await encodeFixture(saved);
    const decoded = await decodeSave(bytes, {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    const restored = createRuntime(decoded.snapshot, false, [[8, 8]], { registry });
    const before = restored.inventory.snapshotState();
    expect(restored.world.snapshotColumns((id) => registry.blocks[id]!.id)).toEqual(saved.world.columns);
    for (const cx of [0, 1, 2]) {
      expect(restored.world.isTouched(cx, 0)).toBe(true);
    }
    const furnish = vi.spyOn(source, 'furnitureIn');
    for (const cx of [0, 1, 2]) {
      restored.session.onColumn(cx, 0, source);
    }
    expect(furnish).not.toHaveBeenCalled();
    expect(restored.inventory.snapshotState()).toEqual(before);
    expect(restored.inventory.entities.at(...shelf.pos)).toBeUndefined();
    expect(restored.inventory.itemByUid(contentUid)).toMatchObject(loot);
    expect([...restored.inventory.items()].filter(({ item }) => item.type === loot.type)).toHaveLength(4);
    expect(restored.inventory.entities.at(...second.pos)?.damage).toBe(4);
  });

  it('does not settle power when a column supplies no stock, while still marking arrival and observing empty piles', () => {
    const registry = registryFixture();
    const inventory = new Inventory(registry);
    const settlePower = vi.fn();
    inventory.settlePower = settlePower;
    const consumed = new Set<string>();
    const owner = createColumnSupply({ inventory, consumed, seed: 7, blockSize: 0.5, kind: 'live' });
    const emptyGround = {
      ...fixtureLootPoint({ kind: 'fixed', items: [] }),
      id: 'supply_fixture_empty_ground',
      channel: 'ground' as const,
      position: [CHUNK + 2, 2, 2] as Vec3,
      destination: [CHUNK + 2, 2, 2] as Vec3,
    };
    const source: ColumnSource = {
      furnitureIn: () => [],
      lootPointsIn: (cx, cz) => (cx === 1 && cz === 0 ? [emptyGround] : []),
      supplySourcesIn: () => [],
      actorsIn: () => [],
    };
    const observedPiles: string[] = [];
    const observer = {
      piece: vi.fn(),
      pile: (pile: { id: string }, outcomes: readonly unknown[]) => {
        observedPiles.push(`${pile.id}:${outcomes.length}`);
      },
    };

    owner.arrive(0, 0, source, observer);
    owner.arrive(1, 0, source, observer);

    expect(settlePower).not.toHaveBeenCalled();
    expect(observer.piece).not.toHaveBeenCalled();
    expect(observedPiles).toEqual(['supply_fixture_empty_ground:0']);
    expect(owner.arrived([0, 0, 0])).toBe(true);
    expect(owner.arrived([CHUNK, 0, 0])).toBe(true);
  });

  it('keeps sim.time on mid-frame column arrival when an unrecorded command already advanced power past the last tick', () => {
    const registry = registryFixture();
    const runtime = createRuntime(undefined, false, [[8, 8]], { registry });
    runtime.sim.paused = false;
    // Half a player tick past tick 0 so sim.time sits ahead of player.done.
    runtime.session.frame(0.01);
    const done = runtime.sim.scheduler.doneOf('player');
    expect(runtime.sim.time).toBeGreaterThan(done);
    // An unrecorded command settles power into the frame remainder before a stocked column arrives.
    runtime.inventory.settlePower();
    const powerBefore = runtime.session.power!.network.gameMilliseconds;
    expect(powerBefore).toBeGreaterThan(0);

    const source: ColumnSource = {
      furnitureIn: () => [],
      lootPointsIn: (cx, cz) => (cx === 1 && cz === 0 ? [ground] : []),
      supplySourcesIn: () => [[1, 0]],
      actorsIn: () => [],
    };
    expect(() => runtime.session.onColumn(1, 0, source)).not.toThrow();
    expect(runtime.session.power!.network.gameMilliseconds).toBe(powerBefore);
    expect([...runtime.inventory.items()].filter(({ item }) => item.type === loot.type)).toHaveLength(1);
  });
});
