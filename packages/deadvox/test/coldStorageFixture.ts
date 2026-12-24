import type { FurnitureDef, ItemDef, Registry } from '@skelly/engine/content';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { foodMillisecondsAt } from '@skelly/engine/internal/core/food.ts';
import type { PowerDeviceDef } from '@skelly/engine/internal/core/powerContent.ts';
import type { PlacedPowerDevice } from '@skelly/engine/internal/core/sitePower.ts';
import { gameMinutes, gameSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import type { Item } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { type BlockEntity, CHUNK, Chunk, makeScale, type Vec3, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { fixtureFood, foodFixtureRegistry } from './foodFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

/** Food that outlasts the spans these sessions play, so only the fixture's own rate decides what is left of it. */
export const keepingFood: ItemDef = {
  ...fixtureFood,
  id: 'fixture_keeping_food',
  food: { ...fixtureFood.food!, rotsAfterGameHours: gameSeconds(1800), consumeSimSeconds: simSeconds(1) },
};

export const COLD_FRACTION = 0.25;
export const coldAge = (gameMilliseconds: number): number => gameMilliseconds * COLD_FRACTION;
/** Fuel for this many game milliseconds at the fixture generator's burn of one litre per game hour. */
const litresFor = (gameMilliseconds: number) => gameMilliseconds / 3_600_000;

const base = foodFixtureRegistry(baseRegistry());
const piece = (id: string, from: string, device: string, extra: Partial<FurnitureDef>): FurnitureDef => {
  const def = base.furniture.get(from)!;
  return {
    ...def,
    id,
    size: [1, 1, 1],
    shape: undefined,
    massKg: 5,
    ...extra,
    power: { device, fuelLitres: 0, enabled: true, ...extra.power },
  } as FurnitureDef;
};

interface Options {
  /** How long each grid's generator runs from the start of a new game. */
  readonly fuelMs?: number;
  /** The fixture generator's output; the default carries every fixture load. */
  readonly watts?: number;
  /** A device besides the fridge on the first grid. */
  readonly load?: string;
  readonly restore?: SaveSnapshot;
  /** Terrain the game can change, which placement needs before it looks at a spot. */
  readonly placement?: boolean;
}

/** A test-owned recipe that places a block, so a placement preview reaches the world's own admission. */
export const PLACEMENT_RECIPE = 'fixture_placement';

/** Where the fixture's pieces stand: a grid either side of the player, each with its own generator. */
const FRIDGE: Vec3 = [-2, 1, 0];
export const OTHER_GRID_CELL: Vec3 = [2, 1, 0];

/** Fuel that runs out mid-way between two power ticks. */
export const DRY_AT_MS = 90_000;

/** Plays to a moment past the dry instant that no power tick has reached, so power still stands before it. */
export const runPastDry = ({ run, simAt }: Pick<ReturnType<typeof coldSession>, 'run' | 'simAt'>): void => {
  run(simAt(DRY_AT_MS) - 0.1);
  run(simAt(DRY_AT_MS) + 0.2, 0.3);
};

export const coldSession = ({ fuelMs = 36_000_000, watts = 1000, load, restore, placement }: Options = {}) => {
  const generator: PowerDeviceDef = {
    id: 'fixture_generator',
    kind: 'generator',
    priority: 0,
    outputWatts: watts,
    burnLitresPerGameHour: 1,
  };
  const registry: Registry = {
    ...base,
    items: new Map(base.items).set(keepingFood.id, keepingFood),
    recipes: new Map(base.recipes).set(PLACEMENT_RECIPE, {
      id: PLACEMENT_RECIPE,
      category: 'repair_structures',
      tags: [],
      searchTerms: [],
      result: { block: 'stone', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: fixtureFood.id, count: 1 }]],
    }),
    powerDevices: new Map(base.powerDevices).set(generator.id, generator),
    furniture: new Map(base.furniture)
      .set('fixture_fridge', piece('fixture_fridge', 'fridge', 'house_fridge', { coldFoodRate: COLD_FRACTION }))
      .set(
        'fixture_generator',
        piece('fixture_generator', 'fuel_generator', generator.id, {
          power: { device: generator.id, fuelLitres: litresFor(fuelMs), enabled: true },
        }),
      )
      .set('fixture_load', piece('fixture_load', 'fridge', load ?? 'house_fridge', {})),
  };
  const device = (type: string, pos: Vec3, grid: string): PlacedPowerDevice => ({
    type,
    pos,
    grid,
    entitySpec: { type, pos, size: [1, 1, 1], facing: 'n' },
  });
  const devices = [
    device('fixture_generator', [-3, 1, 0], 'a'),
    device('fixture_fridge', FRIDGE, 'a'),
    device('fixture_generator', [3, 1, 0], 'b'),
    ...(load ? [device('fixture_load', [-2, 1, 1], 'a')] : []),
  ];
  const world = new World();
  const floor = registry.blockIds.get('stone')!;
  const columns = [
    [-1, -1],
    [-1, 0],
    [0, -1],
    [0, 0],
  ] as const;
  for (const [cx, cz] of columns) {
    const chunk = new Chunk(cx, 0, cz);
    for (let x = 0; x < CHUNK; x++) {
      for (let z = 0; z < CHUNK; z++) {
        chunk.set(x, 0, z, floor);
      }
    }
    world.addChunk(chunk);
  }
  const terrainDestruction = placement
    ? {
        terrain: new CanonicalTerrain(
          world,
          fixtureTerrain({ scale: { blockSize: 0.5, minCy: 0, maxCy: 0 }, floor: 0 }),
        ),
        source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
      }
    : undefined;
  const session = createSession({
    ...(terrainDestruction ? { terrainDestruction } : {}),
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale: makeScale(0.5),
    seed: 7,
    start: 0,
    ...(restore ? { restore } : {}),
    spawn: [0, 1, 0],
    ready: () => true,
    isSolid: (_x, y) => y === 0,
    isOpaque: () => false,
    powerDevices: devices,
    powerRegions: [
      { grid: 'a', min: [-6, 0, -6], max: [-1, 4, 6] },
      { grid: 'b', min: [1, 0, -6], max: [6, 4, 6] },
    ],
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  if (!restore) {
    const source = (cx: number, cz: number) =>
      devices.filter(({ pos }) => Math.floor(pos[0] / CHUNK) === cx && Math.floor(pos[2] / CHUNK) === cz);
    for (const [cx, cz] of columns) {
      session.onColumn(cx, cz, {
        furnitureIn: (x: number, z: number) => source(x, z).map(({ entitySpec }) => ({ spec: entitySpec!, loot: [] })),
        lootPointsIn: () => [],
        supplySourcesIn: () => [],
        actorsIn: () => [],
      });
    }
  }
  session.sim.paused = false;
  const { inventory, sim } = session;
  const fridge = (): BlockEntity => [...session.entities.records].find(({ type }) => type === 'fixture_fridge')!;
  /** The food clock, which a save and the next tick agree on. */
  const now = () => foodMillisecondsAt(sim.calendar);
  if (!restore) {
    session.entities.markSearched(fridge());
  }
  const stock = (count = 1, type: string = keepingFood.id): Item => {
    const item = inventory.create(type, count, 1, sim.calendar);
    if (!inventory.add(item, { kind: 'furniture', entity: fridge(), pocket: 0 })) {
      throw new Error('Fixture food did not fit');
    }
    return item;
  };
  /** Frames up to a simulation time, one at a time as a game plays them. */
  const run = (until: number, frame = 0.25) => {
    while (sim.time < until - 1e-9) {
      session.frame(frame, simSeconds(until));
    }
  };
  /** The simulation time at which this much game time has passed. */
  const simAt = (gameMilliseconds: number) => gameMilliseconds / (sim.clock.ratio * 1000);
  return {
    session,
    world,
    fridge,
    now,
    stock,
    run,
    simAt,
    age: (item: Item) => inventory.currentFood(item)!.gameMilliseconds,
    /** The game saved now, read back as a load reads it. */
    saved: async () => {
      const snapshot = session.snapshot({ worldId: 'cold-fixture', characterId: 'survivor' });
      return (
        await decodeSave(await encodeFixture(snapshot), {
          version: formatVersion,
          contentLookup: (...query) => contentLookup(registry, ...query),
        })
      ).snapshot;
    },
  };
};
