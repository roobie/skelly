import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { housingContentIssues, partFailure } from '@skelly/engine/internal/core/housing.ts';
import { illuminationAt } from '@skelly/engine/internal/core/illumination.ts';
import { conditionBand } from '@skelly/engine/internal/core/items.ts';
import { gameMillisecondsAt } from '@skelly/engine/internal/core/power.ts';
import { POWER_UNITS } from '@skelly/engine/internal/core/powerContent.ts';
import { type PlacedPowerDevice, placedPowerDevices } from '@skelly/engine/internal/core/sitePower.ts';
import { compileAssembly, type Facing } from '@skelly/engine/internal/core/templates.ts';
import { simTimestamp } from '@skelly/engine/internal/core/time.ts';
import { CraftCommands, claimed, HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveContentQuery } from '@skelly/engine/save';
import { bindReach, Character, Simulation } from '@skelly/engine/sim';
import { BlockEntities, type BlockEntity, SitePower, type Vec3 } from '@skelly/engine/world';
import { LightPool } from '@skelly/presentation/render';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { PerspectiveCamera, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { BASE_CLOCK, BASE_DAY_CYCLE } from './dayPhaseFixture.ts';
import { fixtureSources } from './economyFixtures.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import {
  advance,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  formatVersion,
  registry,
} from './snapshotTestSupport.ts';

const generator = 'fixture_generator';
const lamp = 'fixture_lamp';
const machine = 'fixture_machine';
const furniture = registry.furniture.values().next().value!;
const fixtureRegistry = {
  ...registry,
  // Content's own devices stay, since furnished content pieces join the network wherever they stand.
  powerDevices: new Map([
    ...registry.powerDevices,
    [
      'fixture_supply',
      {
        id: 'fixture_supply',
        kind: 'generator' as const,
        priority: 0,
        outputWatts: 1000,
        burnLitresPerGameHour: 3600 / BASE_CLOCK.ratio,
      },
    ],
    ['fixture_load', { id: 'fixture_load', kind: 'consumer' as const, priority: 1, demandWatts: 10 }],
  ]),
  furniture: new Map([
    ...registry.furniture,
    [generator, { ...furniture, id: generator, power: { device: 'fixture_supply', fuelLitres: 4, enabled: true } }],
    [
      lamp,
      {
        ...furniture,
        id: lamp,
        power: {
          device: 'fixture_load',
          fuelLitres: 0,
          enabled: true,
          light: { color: '#ffffff', intensity: 20, radius: 8, seenFrom: 80 },
        },
      },
    ],
    [machine, { ...furniture, id: machine, power: { device: 'fixture_load', fuelLitres: 0, enabled: true } }],
  ]),
};
const loads: PlacedPowerDevice[] = [0, 8, 16].flatMap((y) => [
  { type: lamp, pos: [0, y, 0], grid: 'fixture' },
  { type: machine, pos: [4, y, 0], grid: 'fixture' },
]);
const devices: PlacedPowerDevice[] = [{ type: generator, pos: [8, 16, 0], grid: 'fixture' }, ...loads];
const options = { registry: fixtureRegistry, powerDevices: devices };

describe('authored facility power', () => {
  it('extracts a fuelled generator on the lab entry storey and serves authored consumers on every storey', () => {
    const assembly = registry.mapAssemblies.get('gauntlet_lab')!;
    const template = compileAssembly(registry, assembly, { seed: 1, siteId: 'fixture' });
    const placed = placedPowerDevices(registry, [{ template, origin: [0, 0, 0], turn: 0 }]);
    const supply = placed.filter(
      ({ type }) => registry.powerDevices.get(registry.furniture.get(type)!.power!.device)!.kind === 'generator',
    );
    expect(supply.length).toBeGreaterThan(0);
    expect(registry.furniture.get(supply[0]!.type)!.power!.fuelLitres).toBeGreaterThan(0);
    const storeys = assembly.slots.filter(({ choices }) => choices?.every(({ ref }) => ref.kind === 'assembly'));
    expect(storeys.length).toBeGreaterThan(1);
    const entry = Math.max(...storeys.map(({ at }) => at[1]));
    expect(supply[0]!.pos[1]).toBeGreaterThan(entry);
    const grid = new SitePower({
      registry,
      inventory: new Inventory(registry),
      devices: placed,
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
    });
    for (const storey of storeys) {
      const consumers = placed.filter(({ type, pos }) => {
        const spec = registry.furniture.get(type)!.power!;
        return (
          pos[1] >= storey.at[1] &&
          pos[1] < storey.at[1] + storey.size[1] &&
          spec.enabled &&
          !registry.furniture.get(type)!.charger &&
          registry.powerDevices.get(spec.device)!.kind === 'consumer'
        );
      });
      expect(consumers.length).toBeGreaterThan(0);
      expect(consumers.every((device) => grid.isPowered(device))).toBe(true);
    }
  });

  describe('grids', () => {
    const kindOf = (type: string) => registry.powerDevices.get(registry.furniture.get(type)!.power!.device)!.kind;
    const lab = compileAssembly(registry, registry.mapAssemblies.get('gauntlet_lab')!, { seed: 1, siteId: 'fixture' });
    // The lab, and beside it a copy stripped of its sources, so only another placement could power its consumers.
    const unsupplied = {
      ...lab,
      pieces: lab.pieces.filter(
        ({ furniture: type }) => !registry.furniture.get(type)!.power || ['consumer', 'switch'].includes(kindOf(type)),
      ),
    };
    const besideX = lab.size[0] * 2;
    const site = (grid?: string) => {
      const keyed = grid ? { grid } : {};
      const placed = placedPowerDevices(registry, [
        { template: lab, origin: [0, 0, 0], turn: 0, ...keyed },
        { template: unsupplied, origin: [besideX, 0, 0], turn: 0, ...keyed },
      ]);
      const consumers = (beside: boolean) =>
        placed.filter(
          ({ type, pos }) =>
            pos[0] >= besideX === beside &&
            registry.furniture.get(type)!.power!.enabled &&
            !registry.furniture.get(type)!.charger &&
            kindOf(type) === 'consumer',
        );
      const power = new SitePower({
        registry,
        inventory: new Inventory(registry),
        devices: placed,
        clock: BASE_CLOCK,
        cycle: BASE_DAY_CYCLE,
        blockSize: 0.5,
      });
      return { power, placed, supplied: consumers(false), beside: consumers(true) };
    };

    const separate = site();
    const joined = site('lab');

    it('powers nothing in another placement from a source in one', () => {
      const { power, supplied, beside } = separate;
      expect(supplied.length).toBeGreaterThan(0);
      expect(beside.length).toBeGreaterThan(0);
      expect(supplied.every((device) => power.isPowered(device))).toBe(true);
      expect(beside.some((device) => power.isPowered(device))).toBe(false);
    });

    it('shares power between placements that name one grid key', () => {
      const { power, beside } = joined;
      expect(beside.length).toBeGreaterThan(0);
      expect(beside.every((device) => power.isPowered(device))).toBe(true);
    });

    it("loads a save wired by the layout's grids, with its power flags right before any tick", () => {
      // Saved while the placements were separate grids, loaded where they share one.
      const loaded = new SitePower({
        registry,
        inventory: new Inventory(registry),
        devices: joined.placed,
        clock: BASE_CLOCK,
        cycle: BASE_DAY_CYCLE,
        blockSize: 0.5,
        saved: separate.power.snapshot(),
      });
      expect(joined.beside.length).toBeGreaterThan(0);
      expect(joined.beside.every((device) => loaded.isPowered(device))).toBe(true);
    });
  });

  it('powers every floor without streaming, burns fuel on sim time, and blacks out rendered lights', () => {
    const runtime = createRuntime(undefined, false, undefined, options);
    const power = runtime.session.power!;
    expect(loads.every((load) => power.isPowered(load))).toBe(true);
    expect(power.lights()).toHaveLength(3);
    const initialFuel = power.network.snapshot().devices.find(({ type }) => type === 'fixture_supply')!.fuelUnits;
    advance(runtime, 120);
    const fuel = power.network.snapshot().devices.find(({ type }) => type === 'fixture_supply')!.fuelUnits;
    expect(fuel).toBeGreaterThan(0);
    expect(fuel).toBeLessThan(initialFuel);
    const pool = new LightPool(new Scene(), TEST_SENSE_TUNING.light);
    const context = {
      held: { lightPositionOf: () => false },
      camera: new PerspectiveCamera(),
      blockSize: 0.5,
      daylightScale: 1,
    };
    pool.update(runtime.inventory, { ...context, fixtures: power.lights() });
    expect(pool.lights.some(({ intensity }) => intensity > 0)).toBe(true);
    advance(runtime, 180);
    expect(loads.every((load) => !power.isPowered(load))).toBe(true);
    expect(power.network.snapshot().devices.find(({ type }) => type === 'fixture_supply')!.fuelUnits).toBe(0);
    pool.update(runtime.inventory, { ...context, fixtures: power.lights() });
    expect(pool.lights.every(({ intensity }) => intensity === 0)).toBe(true);
  });

  describe('light emitter', () => {
    const lit = (light: { offset?: Vec3 }, size: Vec3, device: Omit<PlacedPowerDevice, 'type' | 'grid'>) => {
      const shining = {
        ...furniture,
        id: lamp,
        size,
        power: {
          device: 'fixture_load',
          fuelLitres: 0,
          enabled: true,
          light: { color: '#ffffff', intensity: 20, radius: 8, seenFrom: 80, ...light },
        },
      };
      const stack = { ...fixtureRegistry, furniture: new Map(fixtureRegistry.furniture).set(lamp, shining) };
      const inventory = new Inventory(stack);
      const power = new SitePower({
        registry: stack,
        inventory,
        devices: [
          { type: generator, pos: [8, 16, 0], grid: 'fixture' },
          { type: lamp, grid: 'fixture', ...device },
        ],
        clock: BASE_CLOCK,
        cycle: BASE_DAY_CYCLE,
        blockSize: 0.5,
      });
      return { inventory, power };
    };
    const spec = (pos: Vec3, size: Vec3, facing: Facing) => ({ pos, entitySpec: { type: lamp, pos, size, facing } });

    /** Where the renderer's slot sits, in blocks, and whether gameplay reads the light's full strength at `point`. */
    const emission = ({ inventory, power }: ReturnType<typeof lit>, point: Vec3) => {
      const [fixture] = power.lights();
      const blockSize = 0.5;
      const pool = new LightPool(new Scene(), TEST_SENSE_TUNING.light);
      pool.update(inventory, {
        held: { lightPositionOf: () => false },
        camera: new PerspectiveCamera(),
        blockSize,
        daylightScale: 1,
        fixtures: power.lights(),
      });
      const [slot] = pool.lights.filter(({ intensity }) => intensity > 0);
      const { pointDecay, nearFieldMetres } = claimed(inventory.registry.senses, 'player')!.light.illumination;
      const scene = {
        inventory,
        sky: { visibilityAt: () => 0 },
        gameHour: 0,
        cycle: BASE_DAY_CYCLE,
        fixtures: power.lights(),
        isBlocking: () => false,
        blockSize,
        holder: point,
      };
      const full = fixture!.intensity / nearFieldMetres ** pointDecay;
      return {
        rendered: slot!.position.toArray().map((value) => value / blockSize),
        fullStrength: Math.abs(illuminationAt(scene, point) - full) < 1e-9,
      };
    };

    it('shines from the centre of its origin cell when no offset is authored', () => {
      const point: Vec3 = [2.5, 4.5, 6.5];
      expect(emission(lit({}, [1, 3, 1], { pos: [2, 4, 6] }), point)).toEqual({ rendered: point, fullStrength: true });
    });

    it('moves both the rendered light and the light gameplay reads by an authored offset', () => {
      const point: Vec3 = [2.75, 6.5, 6.25];
      const moved = lit({ offset: [0.25, 2, -0.25] }, [1, 3, 1], { pos: [2, 4, 6] });
      expect(emission(moved, point)).toEqual({ rendered: point, fullStrength: true });
    });

    it('turns an authored offset with the piece', () => {
      const point: Vec3 = [2.5, 4.5, 6.75];
      const turned = lit({ offset: [0.25, 0, 0] }, [2, 1, 1], spec([2, 4, 6], [1, 1, 2], 'e'));
      expect(emission(turned, point)).toEqual({ rendered: point, fullStrength: true });
    });
  });

  it('round-trips partial fuel and grid state through the save format and continues to the same blackout', async () => {
    const runtime = createRuntime(undefined, false, undefined, options);
    advance(runtime, 137);
    const saved = capture(runtime);
    expect(saved.world.power!.devices.some(({ fuelUnits }) => fuelUnits > 0)).toBe(true);
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    expect(decoded.snapshot.world.power).toEqual(saved.world.power);
    const restored = createRuntime(decoded.snapshot, false, undefined, options);
    expect(restored.session.power!.network.snapshot()).toEqual(runtime.session.power!.network.snapshot());
    advance(runtime, 180);
    advance(restored, 180);
    expect(restored.session.power!.network.snapshot()).toEqual(runtime.session.power!.network.snapshot());
    expect(loads.every((load) => !restored.session.power!.isPowered(load))).toBe(true);
  });
});

const MODULE = 'fixture_plant_module';
const WORN_MODULE = 'fixture_plant_worn_module';
const CRITICAL_MODULE = 'fixture_plant_critical_module';
const READY_MODULE = 'fixture_plant_ready_module';
const CORE = 'fixture_plant_core';
const DUD = 'fixture_plant_dud';
const STOCK = 'fixture_plant_stock';
const CELL = 'fixture_charger_cell';
const CHARGER = 'fixture_charger';
const STORE = 'fixture_plant_store';
const BIG = 'fixture_plant_big_load';
const SMALL = 'fixture_plant_small_load';
const SERVICE = 'fixture_plant_service';
const HUM = 'fixture_plant_hum';
const WATTS = 10;
const INSTANT = { service: { timeGameMinutes: 0 } };
const SEED = 29;
const item = (id: string) => ({ id, name: 'Fixture plant part', category: 'material', size: [1, 1], weight: 1 });
const piece = (id: string, device: string, extra: object = {}) => ({
  id,
  name: 'Fixture plant piece',
  size: [1, 1, 1],
  massKg: 1,
  color: '#777777',
  power: { device, fuelLitres: 0, enabled: true },
  ...extra,
});
// The core starts absent, the authored failure; the casing's seeded range stays above its ruin-only gate.
const moduleFurniture = (id: string, casing: object) =>
  piece(id, MODULE, {
    breach: { minimumStrength: 1, durability: 100 },
    takeApart: { parts: MODULE },
    power: {
      device: MODULE,
      fuelLitres: 0,
      enabled: true,
      requires: [
        { slot: 'core', parts: [CORE], minimum: 0.5, critical: true },
        { slot: 'casing', ...casing },
      ],
    },
  });
const plantRegistry = baseRegistryWith(
  fixtureSources([
    {
      source: 'plant-module-fixture',
      data: {
        items: [
          item(CORE),
          item(DUD),
          item(STOCK),
          { ...item(CELL), consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } } },
        ],
        sounds: [{ ...baseRegistry().sounds.values().next().value!, id: HUM }],
        powerDevices: [
          { id: MODULE, kind: 'inexhaustible', priority: 0, outputWatts: WATTS, hum: { sound: HUM, radiusMetres: 1 } },
          { id: STORE, kind: 'battery', priority: 0, capacityWh: 1000, chargeEfficiency: 1, dischargeEfficiency: 1 },
          { id: BIG, kind: 'consumer', priority: 0, demandWatts: WATTS * 1.5 },
          { id: SMALL, kind: 'consumer', priority: 1, demandWatts: WATTS / 2 },
        ],
        partBlueprints: [
          {
            id: MODULE,
            slots: [
              { id: 'core', name: 'Core socket', accepts: [CORE, DUD], ...INSTANT },
              {
                id: 'casing',
                name: 'Casing seat',
                accepts: [CORE],
                initial: { item: CORE, condition: [0.5, 0.9] },
                ...INSTANT,
              },
            ],
          },
          // Every baseline part works, so it produces before any event touches it.
          {
            id: READY_MODULE,
            slots: [
              {
                id: 'core',
                name: 'Core socket',
                accepts: [CORE],
                initial: { item: CORE, condition: [0.6, 1] },
                ...INSTANT,
              },
            ],
          },
        ],
        furniture: [
          moduleFurniture(MODULE, { parts: [CORE] }),
          // Seeded at 0.5 to 0.9 against a 0.7 minimum, so a world could start with an unauthored failure.
          moduleFurniture(WORN_MODULE, { parts: [CORE], minimum: 0.7 }),
          moduleFurniture(CRITICAL_MODULE, { parts: [CORE], minimum: 0.7, critical: true }),
          piece(READY_MODULE, MODULE, {
            breach: { minimumStrength: 1, durability: 100 },
            takeApart: { parts: READY_MODULE },
            power: {
              device: MODULE,
              fuelLitres: 0,
              enabled: true,
              requires: [{ slot: 'core', parts: [CORE], minimum: 0.5 }],
            },
          }),
          piece(CHARGER, SMALL, {
            breach: { minimumStrength: 1, durability: 100 },
            container: { pockets: [{ grid: [1, 1], handlingSimSeconds: 1 }], accepts: [CELL], maxCount: 1 },
            charger: { pocket: 0, efficiency: 1 },
          }),
          piece(STORE, STORE),
          piece(BIG, BIG),
          piece(SMALL, SMALL),
        ],
        recipes: [
          {
            id: SERVICE,
            kind: 'repair',
            result: { item: STOCK, count: 1 },
            repair: { entity: MODULE, skill: 'crafting', amount: 20, perSkill: 0 },
            timeGameMinutes: 1,
            skills: {},
            qualities: {},
            components: [[{ item: STOCK, count: 1 }]],
          },
        ],
      },
    },
  ]),
);
const plantLookup = (...query: SaveContentQuery): boolean => lookupSaveContent(plantRegistry, ...query);
const placed = (type: string, x: number): PlacedPowerDevice => {
  const pos: Vec3 = [x, 1, 0];
  return { type, pos, grid: 'fixture', entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' } };
};
const [first, second, store, big, small] = [
  placed(MODULE, 1),
  placed(MODULE, 3),
  placed(STORE, 5),
  placed(BIG, 7),
  placed(SMALL, 9),
] as const;
/**
 * Delivers every placed piece the way its column's arrival does, through the furnishing owner: an arrived column
 * holds all its pieces, so a wired load is never missing where it was placed.
 */
const arrivePieces = (inventory: Inventory, placedDevices: readonly PlacedPowerDevice[], wear?: number) =>
  placedDevices.map((device) =>
    inventory.furnishSpawn({ spec: device.entitySpec!, loot: [], ...(wear === undefined ? {} : { wear }) }),
  );
/** A plant whose columns have arrived, unless `arrival` is false; then `arrive` delivers them later. */
const plant = (placedDevices: readonly PlacedPowerDevice[], arrival = true) => {
  const inventory = new Inventory(plantRegistry, undefined, new BlockEntities(plantRegistry, SEED));
  let arrived = false;
  const power = new SitePower({
    registry: plantRegistry,
    inventory,
    devices: placedDevices,
    clock: BASE_CLOCK,
    cycle: BASE_DAY_CYCLE,
    blockSize: 0.5,
    arrived: () => arrived,
  });
  const arrive = (wear?: number) => {
    const pieces = arrivePieces(inventory, placedDevices, wear);
    arrived = true;
    return pieces;
  };
  if (arrival) {
    arrive();
  }
  return { inventory, power, arrive };
};
const housing = (inventory: Inventory, device: PlacedPowerDevice) => inventory.entities.atOrigin(device.pos)!;
const fitCore = (inventory: Inventory, device: PlacedPowerDevice, slot: string) => {
  const part = inventory.create(CORE);
  if (!inventory.add(part, { kind: 'pile', pos: [0, 1, 0] })) {
    throw new Error('Fixture part did not land');
  }
  const refusal = inventory.housingTransfer({
    kind: 'fit',
    entityUid: housing(inventory, device).uid,
    slot,
    itemUid: part.uid,
  });
  if (refusal) {
    throw new Error(refusal);
  }
};
const stored = (power: SitePower) =>
  power.network.snapshot().devices.find(({ type }) => type === STORE)!.storedMicrojoules;
const gameMs = (at: number) => gameMillisecondsAt(BASE_CLOCK, at);
const energy = (watts: number, from: number, to: number) => watts * POWER_UNITS.rate * (gameMs(to) - gameMs(from));

describe('placed charger furnishing', () => {
  it('arrives with wear, required pocket stock and surface loot once, then binds and charges that owned cell', () => {
    const charger = placed(CHARGER, 1);
    const source = placed(READY_MODULE, 3);
    const inventory = new Inventory(plantRegistry, undefined, new BlockEntities(plantRegistry, SEED));
    let arrived = false;
    let power = new SitePower({
      registry: plantRegistry,
      inventory,
      devices: [source, charger],
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
      arrived: () => arrived,
    });
    power.advance(simTimestamp(1));
    expect(inventory.entities.atOrigin(charger.pos)).toBeUndefined();
    power = new SitePower({
      registry: plantRegistry,
      inventory,
      devices: [source, charger],
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
      arrived: () => arrived,
      saved: power.network.snapshot(),
    });
    expect(inventory.entities.atOrigin(charger.pos)).toBeUndefined();
    const spawn = {
      spec: charger.entitySpec!,
      loot: [{ type: CELL, count: 1, condition: 1, charge: 0 }],
      fixedCount: 1,
      surfaceLoot: [{ type: STOCK, count: 1, condition: 1 }],
      wear: 0.5,
    };
    const entity = inventory.furnishSpawn(spawn)!;
    inventory.furnishSpawn({ spec: source.entitySpec!, loot: [] });
    arrived = true;
    expect(entity).toBeDefined();
    expect(inventory.entities.conditionOf(entity)).toBeLessThan(1);
    const cell = entity.pockets![0]![0]!.item;
    expect(cell.type).toBe(CELL);
    expect([...inventory.piles.values()].flatMap(({ items }) => items).map((entry) => entry.item.type)).toEqual([
      STOCK,
    ]);
    const before = inventory.snapshotState();
    expect(inventory.furnishSpawn(spawn)).toBeUndefined();
    expect(inventory.snapshotState()).toEqual(before);
    const id = power.chargerId(entity)!;
    expect(id).toBeDefined();
    expect(power.chargers!.start(simTimestamp(1), id, cell)).toEqual({ ok: true });
    power.advance(simTimestamp(2));
    expect(cell.batteryMicrojoules).toBeGreaterThan(0);
    expect(entity.charging?.batteryUid).toBe(cell.uid);
    expect(power.chargerId(entity)).toBe(id);
  });
});

describe('part-gated module sources', () => {
  it('projects the worst required band without allocating baseline parts or changing power', () => {
    const { inventory, power } = plant([first]);
    const entity = housing(inventory, first);
    expect(power.instruments(entity)).toEqual({
      kind: 'plant',
      enabled: true,
      producing: false,
      band: undefined,
      failures: [{ slot: 'core', cause: 'absent' }],
      load: 0,
    });
    fitCore(inventory, first, 'core');
    const parts = inventory.entities.housingView(entity);
    const conditions = parts.map(({ part }) => part!.condition);
    expect(new Set(conditions).size).toBeGreaterThan(1);
    const before = inventory.snapshotState();
    const powerBefore = power.network.snapshot();
    expect(power.instruments(entity)).toEqual({
      kind: 'plant',
      enabled: true,
      producing: true,
      band: conditionBand(plantRegistry, Math.min(...conditions)),
      failures: [],
      load: 0,
    });
    expect(inventory.snapshotState()).toEqual(before);
    expect(power.network.snapshot()).toEqual(powerBefore);
    expect(inventory.entities.housingView(entity)).toEqual(parts);
  });

  it('ignores unrequired slots in the projected band and gives stopped production precedence', () => {
    const definition = plantRegistry.furniture.get(MODULE)!;
    const instrumentRegistry = {
      ...plantRegistry,
      furniture: new Map(plantRegistry.furniture).set(MODULE, {
        ...definition,
        power: { ...definition.power!, requires: [definition.power!.requires![0]!] },
      }),
    };
    const inventory = new Inventory(instrumentRegistry, undefined, new BlockEntities(instrumentRegistry, SEED));
    arrivePieces(inventory, [first]);
    fitCore(inventory, first, 'core');
    const power = new SitePower({
      registry: instrumentRegistry,
      inventory,
      devices: [first],
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
      arrived: () => true,
    });
    const entity = housing(inventory, first);
    const view = inventory.entities.housingView(entity);
    const required = view.find(({ slot }) => slot === 'core')!.part!;
    const unrequired = view.find(({ slot }) => slot === 'casing')!.part!;
    expect(conditionBand(instrumentRegistry, unrequired.condition)).not.toEqual(
      conditionBand(instrumentRegistry, required.condition),
    );
    expect(power.instruments(entity)).toEqual({
      kind: 'plant',
      enabled: true,
      producing: true,
      band: conditionBand(instrumentRegistry, required.condition),
      failures: [],
      load: 0,
    });
    const control = power.control(entity)!;
    power.network.setEnabled(simTimestamp(0), control.id, false);
    expect(power.instruments(entity)).toEqual({
      kind: 'plant',
      enabled: false,
      producing: false,
      band: undefined,
      failures: [],
      load: 0,
    });
  });

  it('projects no slot fault for a ruined shell retaining healthy required parts', () => {
    const { inventory, power } = plant([first]);
    fitCore(inventory, first, 'core');
    const entity = housing(inventory, first);
    expect(power.instruments(entity)).toMatchObject({ kind: 'plant', producing: true });
    const { durability } = inventory.entities.defOf(entity).breach;
    expect(inventory.entities.bash(entity, { strength: durability, kind: 'blunt' })).toBe('ruined');
    expect(inventory.entities.stands(entity)).toBe(true);
    expect(power.instruments(entity)).toEqual({
      kind: 'plant',
      enabled: true,
      producing: false,
      band: undefined,
      failures: [],
      load: 0,
    });
  });

  it('fails a requirement for an absent, incompatible or worn part by one gate, at ruin when no minimum is authored', () => {
    const [core, casing] = plantRegistry.furniture.get(MODULE)!.power!.requires!;
    expect(partFailure(core!, undefined)).toBe('absent');
    expect(partFailure(core!, { type: DUD, condition: 1 })).toBe('incompatible');
    expect(partFailure(core!, { type: CORE, condition: 0.49 })).toBe('insufficient');
    expect(partFailure(core!, { type: CORE, condition: 0.5 })).toBeUndefined();
    expect(partFailure(casing!, { type: CORE, condition: 0 })).toBe('insufficient');
    expect(partFailure(casing!, { type: CORE, condition: Number.MIN_VALUE })).toBeUndefined();
  });

  it('refuses a non-critical seeded part whose range crosses its minimum, leaving critical ones authored', () => {
    const flagged = housingContentIssues(plantRegistry).map(({ id }) => id);
    expect(flagged).toContain(WORN_MODULE);
    expect(flagged).not.toContain(MODULE);
    expect(flagged).not.toContain(CRITICAL_MODULE);
  });

  it("stops only a failing module's share of the bus while its switch stays on", () => {
    const { inventory, power } = plant([first, second, big, small]);
    const served = () => [big, small].map((load) => power.isPowered(load));
    expect(served()).toEqual([false, false]);
    fitCore(inventory, first, 'core');
    power.advance(simTimestamp(1));
    expect(served()).toEqual([false, true]);
    fitCore(inventory, second, 'core');
    power.advance(simTimestamp(2));
    expect(served()).toEqual([true, true]);
    const removed = inventory.housingTransfer({
      kind: 'remove',
      entityUid: housing(inventory, second).uid,
      slot: 'casing',
      output: { kind: 'pile', pos: [0, 1, 0] },
    });
    expect(removed).toBeUndefined();
    power.advance(simTimestamp(3));
    expect(served()).toEqual([false, true]);
    expect(power.control(housing(inventory, second))?.enabled).toBe(true);
  });

  it('lets each producing module hum and silences a switched-off one', () => {
    const { inventory, power } = plant([first, second]);
    fitCore(inventory, first, 'core');
    fitCore(inventory, second, 'core');
    power.advance(simTimestamp(1));
    const [running, stopped] = [first, second].map((device) => power.control(housing(inventory, device))!.id);
    const humming = () => power.sounds().map(({ key }) => key);
    expect(humming()).toEqual([running, stopped]);
    power.network.setEnabled(simTimestamp(2), stopped!, false);
    expect(humming()).toEqual([running]);
  });

  it('furnishes a module housing whole on arrival, after producing by the baseline parts it arrives with', () => {
    const ready = placed(READY_MODULE, 1);
    const { inventory, power, arrive } = plant([ready, store], false);
    expect(inventory.entities.atOrigin(ready.pos)).toBeUndefined();
    power.advance(simTimestamp(10));
    expect(stored(power)).toBe(energy(WATTS, 0, 10));
    const [arrived] = arrive(0.5);
    expect(arrived).toBeDefined();
    expect(inventory.entities.conditionOf(arrived!)).toBeLessThan(1);
    expect(arrivePieces(inventory, [ready])).toEqual([undefined]);
    power.advance(simTimestamp(20));
    expect(stored(power)).toBe(energy(WATTS, 0, 20));
  });

  it('starts a battery furnished into a generated placement holding the share its stock was authored with, and one not told empty', () => {
    const inventory = new Inventory(plantRegistry, undefined, new BlockEntities(plantRegistry, SEED));
    const power = new SitePower({
      registry: plantRegistry,
      inventory,
      devices: [],
      regions: [{ grid: 'fixture', min: [0, 0, 0], max: [16, 4, 4] }],
      clock: BASE_CLOCK,
      cycle: BASE_DAY_CYCLE,
      blockSize: 0.5,
      arrived: () => true,
    });
    inventory.entities.aroundPartsChange = (entity, change) => power.aroundChange(simTimestamp(0), entity, change);
    const found = placed(STORE, 5);
    power.expectStored(found.entitySpec!, 0.5);
    inventory.furnishSpawn({ spec: found.entitySpec!, loot: [] });
    expect(stored(power)).toBeGreaterThan(0);
    const bare = placed(STORE, 7);
    inventory.furnishSpawn({ spec: bare.entitySpec!, loot: [] });
    const energies = power.network
      .snapshot()
      .devices.filter(({ type }) => type === STORE)
      .map(({ storedMicrojoules }) => storedMicrojoules);
    expect(energies.filter((held) => held === 0)).toHaveLength(1);
  });

  it('settles at a fit and a removal, so neither moves supply across its timestamp, and reads or runs without writing parts', () => {
    const { inventory, power } = plant([first, store]);
    let now = 0;
    inventory.entities.aroundPartsChange = (entity, change) => power.aroundChange(simTimestamp(now), entity, change);
    const built = JSON.stringify(inventory.snapshotState());
    power.advance(simTimestamp(5));
    expect(JSON.stringify(inventory.snapshotState())).toBe(built);
    now = 10;
    expect(power.network.snapshot().atGameMilliseconds).toBeLessThan(gameMs(now));
    fitCore(inventory, first, 'core');
    const fitted = JSON.stringify(inventory.snapshotState());
    power.advance(simTimestamp(30));
    expect(stored(power)).toBe(energy(WATTS, 10, 30));
    expect(JSON.stringify(inventory.snapshotState())).toBe(fitted);
    now = 40;
    expect(power.network.snapshot().atGameMilliseconds).toBeLessThan(gameMs(now));
    const removed = inventory.housingTransfer({
      kind: 'remove',
      entityUid: housing(inventory, first).uid,
      slot: 'core',
      output: { kind: 'pile', pos: [0, 1, 0] },
    });
    expect(removed).toBeUndefined();
    power.advance(simTimestamp(60));
    expect(stored(power)).toBe(energy(WATTS, 10, 40));
  });

  it.each([
    ['falls and survives', (entities: BlockEntities, housed: BlockEntity) => entities.drop(housed, housed.pos[1] - 1)],
    [
      'is lifted and set down elsewhere',
      (entities: BlockEntities, housed: BlockEntity) => {
        entities.lift(housed);
        entities.place(housed, [housed.pos[0], housed.pos[1], housed.pos[2] + 2]);
      },
    ],
  ])('stops producing at the move once its housing %s, with its switch still on', (_, move) => {
    /** A fitted plant whose housing moves at t = 20, through the parts-change wrapper the session installs. */
    const moved = (placedDevices: readonly PlacedPowerDevice[]) => {
      const { inventory, power } = plant(placedDevices);
      fitCore(inventory, first, 'core');
      power.advance(simTimestamp(10));
      const housed = housing(inventory, first);
      inventory.entities.aroundPartsChange = (entity, change) => power.aroundChange(simTimestamp(20), entity, change);
      return { power, housed, move: () => move(inventory.entities, housed) };
    };
    // No battery, so the load shows only what the module supplies.
    const lit = moved([first, small]);
    expect(lit.power.isPowered(small), 'the fitted module must power the load where it was placed').toBe(true);
    lit.move();
    expect(lit.housed.pos).not.toEqual(first.pos);
    expect(lit.power.isPowered(small)).toBe(false);
    expect(lit.power.control(lit.housed)?.enabled).toBe(true);

    const charged = moved([first, store]);
    expect(stored(charged.power), 'the fitted module must produce where it was placed').toBe(energy(WATTS, 0, 10));
    charged.move();
    charged.power.advance(simTimestamp(40));
    expect(stored(charged.power)).toBe(energy(WATTS, 0, 20));
  });

  it('runs no serviced module through its job and settles at both ends, while the other module runs on', () => {
    const { inventory, power } = plant([first, second, store]);
    fitCore(inventory, first, 'core');
    fitCore(inventory, second, 'core');
    const serviced = housing(inventory, first);
    if (inventory.entities.bash(serviced, { strength: 50, kind: 'blunt' }) !== 'damaged') {
      throw new Error('Fixture module was not damaged');
    }
    if (!inventory.add(inventory.create(STOCK), { kind: 'pile', pos: [0, 1, 0] })) {
      throw new Error('Fixture stock did not land');
    }
    const character = new Character(plantRegistry);
    character.initializeProgression({}, [SERVICE]);
    const sim = new Simulation({
      seed: 1,
      registry: plantRegistry,
      clock: BASE_CLOCK,
      bodyTuning: plantRegistry.body.get(fixtureIds.player)!,
      compressionCaps: plantRegistry.compression.get(fixtureIds.player)!.caps,
    });
    const position: Vec3 = [0, 1, 0];
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position,
      blockSize: 0.5,
      clock: BASE_CLOCK,
    });
    sim.actions.craft = craftActionHooks(inventory, character, reach, {
      feet: () => position,
      calendar: () => sim.calendar,
    });
    const commands = new CraftCommands({ inventory, character, sim, queue: new HandlingQueue(inventory), reach });
    const boundaries: number[] = [];
    inventory.entities.aroundPartsChange = (entity: BlockEntity, change) => {
      if (entity === serviced) {
        boundaries.push(sim.time);
      }
      power.aroundChange(simTimestamp(sim.time), entity, change);
    };
    sim.scheduler.advance(5);
    expect(commands.repairEntity(SERVICE, serviced.uid)).toBeUndefined();
    const work = serviced.work!.work!;
    sim.scheduler.advance((work.duration - work.elapsed) / sim.clock.ratio + 5);
    expect(serviced.work).toBeUndefined();
    power.advance(simTimestamp(sim.time));
    const [start, end] = boundaries;
    expect(boundaries).toHaveLength(2);
    expect(gameMs(start!)).toBeGreaterThan(0);
    expect(gameMs(end!)).toBeGreaterThan(gameMs(start!));
    expect(gameMs(sim.time)).toBeGreaterThan(gameMs(end!));
    expect(stored(power)).toBe(
      energy(2 * WATTS, 0, start!) + energy(WATTS, start!, end!) + energy(2 * WATTS, end!, sim.time),
    );
  });

  it('continues a repaired plant the same across a reload taken at the repair', async () => {
    const plantOptions = { registry: plantRegistry, powerDevices: [first, store] };
    const runtime = createRuntime(undefined, false, undefined, plantOptions);
    arrivePieces(runtime.inventory, plantOptions.powerDevices);
    advance(runtime, 30);
    const power = runtime.session.power!;
    expect(power.network.snapshot().atGameMilliseconds).toBeLessThan(gameMs(runtime.sim.time));
    const repairedAt = runtime.sim.time;
    fitCore(runtime.inventory, first, 'core');
    const decoded = await decodeSave(await encodeFixture(capture(runtime)), {
      version: formatVersion,
      contentLookup: plantLookup,
    });
    const restored = createRuntime(decoded.snapshot, false, undefined, plantOptions);
    advance(runtime, 120);
    advance(restored, 120);
    expect(restored.session.power!.network.snapshot()).toEqual(power.network.snapshot());
    const at = power.network.snapshot().atGameMilliseconds;
    expect(stored(power)).toBe(WATTS * POWER_UNITS.rate * (at - gameMs(repairedAt)));
    const parts = (inventory: Inventory) => inventory.entities.housingView(housing(inventory, first));
    expect(parts(restored.inventory)).toEqual(parts(runtime.inventory));
  });
});
