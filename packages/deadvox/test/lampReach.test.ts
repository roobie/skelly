import { type LightMemo, withLightVehicles, worldLightBlocking } from '@skelly/engine/internal/core/collision.ts';
import { LampReachCache } from '@skelly/engine/internal/core/lampReach.ts';
import { raycast, type SolidAt } from '@skelly/engine/internal/core/raycast.ts';
import type { PoweredLight } from '@skelly/engine/internal/core/sitePower.ts';
import { NOT_LOADED, type TerrainRead } from '@skelly/engine/internal/core/terrainRead.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { Inventory } from '@skelly/engine/inventory';
import { VehicleOccupancy } from '@skelly/engine/vehicles';
import { BlockEntities, CHUNK, Chunk, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { createRuntime, registry, scale } from './snapshotTestSupport.ts';

const TUNING = { ...registry.senses.get('player')!.light.illumination.reach, cellBlocks: 1, rangeMetres: 8 };
const wall = sitePalette(registry).paving;

/** A lamp whose body is the one block around its light, or `height` blocks standing from `base`. */
const lampAt = (pos: Vec3, body?: { base: Vec3; height: number }): PoweredLight => {
  const min = body?.base ?? (pos.map(Math.floor) as Vec3);
  return {
    pos,
    color: '#ffffff',
    intensity: 10,
    radius: TUNING.rangeMetres,
    body: { min, max: [min[0] + 1, min[1] + (body?.height ?? 1), min[2] + 1] },
  };
};

const room = () => {
  const world = new World();
  for (let cx = -1; cx <= 8; cx++) {
    world.addChunk(new Chunk(cx, 0, 0));
  }
  const entities = new BlockEntities(registry);
  const cache = new LampReachCache(
    { world, entities },
    (x, y, z) => world.getBlock(x, y, z) !== 0,
    scale.blockSize,
    TUNING,
  );
  return { world, cache };
};

/** A wall one block thick, tall and wide enough that no ray round it stays within the lamp's range. */
const buildWallAt = (world: World, x: number): void => {
  for (let y = 0; y < CHUNK; y++) {
    for (let z = -8; z <= 8; z++) {
      world.setBlock(x, y, z, wall);
    }
  }
};

/** Every cell within `radius` of `centre` along each axis. */
const cube = (centre: Readonly<Vec3>, radius: number): Vec3[] =>
  Array.from({ length: (2 * radius + 1) ** 3 }, (_, index) => {
    const side = 2 * radius + 1;
    return [index % side, Math.floor(index / side) % side, Math.floor(index / side ** 2)].map(
      (offset, axis) => centre[axis]! + offset - radius,
    ) as Vec3;
  });

/** Loads the chunks that cover the block box from `min` to `max`, inclusive. */
const loadBlocks = (world: World, min: Readonly<Vec3>, max: Readonly<Vec3>): void => {
  const [low, high] = [min, max].map((corner) => corner.map((value) => Math.floor(value / CHUNK)));
  for (let cx = low![0]!; cx <= high![0]!; cx++) {
    for (let cy = low![1]!; cy <= high![1]!; cy++) {
      for (let cz = low![2]!; cz <= high![2]!; cz++) {
        world.addChunk(new Chunk(cx, cy, cz));
      }
    }
  }
};

/** A parked hatchback and the lowest and highest corners of everything it occupies, in blocks. */
const parkedHatchback = () => {
  const { inventory } = createRuntime();
  const id = inventory.registerVehicle({
    placementKey: 'reach_vehicle',
    blueprint: 'hatchback',
    origin: [4, 1, 4],
    facing: 'w',
  });
  const boxes = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize).boxes();
  const low = [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as Vec3;
  const high = [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as Vec3;
  return { vehicles: inventory.vehicles, id, low, high };
};

const referenceReaches = (light: PoweredLight, to: Vec3, solid: SolidAt): boolean => {
  const delta = to.map((value, axis) => value - light.pos[axis]!) as Vec3;
  const length = Math.hypot(...delta);
  if (length === 0) {
    return true;
  }
  const ends = new Set([light.pos.map(Math.floor).join(','), to.map(Math.floor).join(',')]);
  return !raycast(light.pos, delta.map((value) => value / length) as Vec3, length, (x, y, z) => {
    const inBody =
      light.body && [x, y, z].every((value, axis) => value >= light.body!.min[axis]! && value < light.body!.max[axis]!);
    return !(ends.has(`${x},${y},${z}`) || inBody) && solid(x, y, z);
  });
};

describe('lamp reach', () => {
  it('bulk light answers match cell queries for terrain, unknown chunks, furniture and changing vehicles', () => {
    const base = registry.blocks.find((block) => block.solid)!;
    const transparent = registry.blocks.length;
    const opaque = transparent + 1;
    const windowDef = [...registry.furniture.values()].find((definition) => definition.window)!;
    const fixtureRegistry = {
      ...registry,
      blocks: [
        ...registry.blocks,
        { ...base, id: 'memo_glass', opaque: false },
        { ...base, id: 'memo_foliage', solid: false, opaque: true },
      ],
      furniture: new Map(registry.furniture).set('memo_window', { ...windowDef, id: 'memo_window' }).set('memo_door', {
        id: 'memo_door',
        name: 'Fixture door',
        color: '#777777',
        size: [1, 3, 2],
        material: 'reach_fixture_material',
        breach: { minimumStrength: 1, durability: 10 },
        door: { methods: {}, handlingSimSeconds: simSeconds(1) },
      }),
    };
    const world = new World();
    world.addChunk(new Chunk(-1, -1, -1, opaque));
    world.setBlock(0, 0, 0, transparent);
    world.setBlock(-1, 0, 0, opaque);
    const source: TerrainRead = {
      version: 0,
      getChunk: (cx, cy, cz) => (cx === 1 ? NOT_LOADED : world.getChunk(cx, cy, cz)),
      getBlock: (x, y, z) => (Math.floor(x / CHUNK) === 1 ? NOT_LOADED : world.getBlock(x, y, z)),
      watchChunks: world.watchChunks.bind(world),
    };
    const entities = new BlockEntities(fixtureRegistry);
    const door = entities.add({ type: 'memo_door', pos: [-1, 1, 2], size: [1, 3, 2], facing: 'n' })!;
    const window = entities.add({ type: 'memo_window', pos: [2, 1, 0], size: [...windowDef.size], facing: 'n' })!;
    // A collection is projected with one registry, so the vehicles stand in this test's registry, not a session's.
    const inventory = new Inventory(fixtureRegistry);
    const id = inventory.registerVehicle({
      placementKey: 'memo_vehicle',
      blueprint: 'hatchback',
      origin: [12, 1, 8],
      facing: 'w',
    });
    const opening = inventory.vehicles
      .get(id)!
      .fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening)!;
    const direct = worldLightBlocking(source, fixtureRegistry, entities, {
      vehicles: inventory.vehicles,
      blockSize: scale.blockSize,
    });
    const furnitureOnly = worldLightBlocking(source, fixtureRegistry, entities);
    const light = withLightVehicles(
      furnitureOnly,
      VehicleOccupancy.of(fixtureRegistry, inventory.vehicles, scale.blockSize, 'light'),
    );
    const makeMemo = (): LightMemo => ({ min: [-2, -2, -2], size: CHUNK + 4, cells: new Uint8Array((CHUNK + 4) ** 3) });
    const check = () => {
      const memo = makeMemo();
      light.fill!(memo);
      const expected = Uint8Array.from(memo.cells, (_, index) => {
        const x = memo.min[0] + (index % memo.size);
        const y = memo.min[1] + Math.floor(index / memo.size ** 2);
        const z = memo.min[2] + (Math.floor(index / memo.size) % memo.size);
        return direct(x, y, z) ? 2 : 1;
      });
      expect(memo.cells).toEqual(expected);
      const directMemo = makeMemo();
      direct.fill!(directMemo);
      expect(directMemo.cells).toEqual(expected);
      expect(expected).toContain(1);
      expect(expected).toContain(2);
      const withoutVehicle = makeMemo();
      furnitureOnly.fill!(withoutVehicle);
      expect(memo.cells.some((value, index) => value !== withoutVehicle.cells[index])).toBe(true);
    };
    check();
    expect(entities.setOpen(door, true)).toBeUndefined();
    const from: Vec3 = [
      window.pos[0] + window.size[0] / 2,
      window.pos[1] + window.size[1] / 2,
      window.pos[2] + window.size[2] / 2 + (windowDef.window!.inside === 'front' ? -2 : 2),
    ];
    expect(entities.operateWindow(window, 'unlatch', from, [])).toBeUndefined();
    expect(entities.operateWindow(window, 'open', from, [])).toBeUndefined();
    inventory.vehicles.setOpen(fixtureRegistry, id, opening.id, true);
    check();
  });

  it.each([
    { cellBlocks: 1, pos: [-1.5, 2.5, -0.5] as Vec3 },
    { cellBlocks: 2, pos: [-2.25, 2, -0.25] as Vec3 },
  ])(
    'matches reference rays through walls and an opening door, querying each blocker once ($cellBlocks)',
    ({ cellBlocks, pos }) => {
      const fixtureRegistry = {
        ...registry,
        furniture: new Map(registry.furniture).set('reach_fixture_door', {
          id: 'reach_fixture_door',
          name: 'Fixture door',
          color: '#777777',
          size: [1, 3, 2],
          material: 'reach_fixture_material',
          breach: { minimumStrength: 1, durability: 10 },
          door: { methods: {}, handlingSimSeconds: simSeconds(1) },
        }),
      };
      const world = new World();
      const entities = new BlockEntities(fixtureRegistry);
      const door = entities.add({ type: 'reach_fixture_door', pos: [1, 1, -1], size: [1, 3, 2], facing: 'n' })!;
      const light = lampAt(pos, { base: [-3, 1, -1], height: 3 });
      const solid: SolidAt = (x, y, z) =>
        (x === 1 && y >= -2 && y < 6 && z >= -4 && z < 4 && !(y >= 1 && y < 4 && z >= -1 && z < 1)) ||
        (z === 2 && x >= -4 && x < 1) ||
        (x === -3 && y >= 1 && y < 4 && z === -1) ||
        entities.isSolid(x, y, z);
      const queries = new Map<string, number>();
      const cache = new LampReachCache(
        { world, entities },
        (x, y, z) => {
          const key = `${x},${y},${z}`;
          queries.set(key, (queries.get(key) ?? 0) + 1);
          return solid(x, y, z);
        },
        scale.blockSize,
        { ...TUNING, cellBlocks },
      );
      const check = () => {
        queries.clear();
        const reach = cache.reachOf(light)!;
        const expected = Uint8Array.from({ length: reach.cells.length }, (_, index) => {
          const cell = [
            index % reach.size,
            Math.floor(index / reach.size ** 2),
            Math.floor(index / reach.size) % reach.size,
          ];
          const to = cell.map((value, axis) => (reach.origin[axis]! + value + 0.5) * cellBlocks) as Vec3;
          return Math.hypot(...to.map((value, axis) => value - pos[axis]!)) <= TUNING.rangeMetres / scale.blockSize
            ? Number(referenceReaches(light, to, solid))
            : 1;
        });
        expect(reach.cells).toEqual(expected);
        expect(expected).toContain(0);
        expect(expected).toContain(1);
        expect(queries.size).toBeGreaterThan(0);
        expect([...queries.values()].every((count) => count === 1)).toBe(true);
        return reach;
      };
      try {
        const closed = check();
        expect(entities.setOpen(door, true)).toBeUndefined();
        const open = check();
        expect(open.cells.some((value, index) => value > closed.cells[index]!)).toBe(true);
        expect(entities.setOpen(door, false)).toBeUndefined();
        expect(check().cells).toEqual(closed.cells);
      } finally {
        cache.dispose();
      }
    },
  );
  const lamp = lampAt([0.5, 4.5, 0.5]);
  const beside: Vec3 = [3.5, 4.5, 0.5];
  const behind: Vec3 = [6.5, 4.5, 0.5];

  it('gives a lamp no light behind a solid wall and full reach on its own side', () => {
    const { world, cache } = room();
    buildWallAt(world, 5);
    const reach = cache.reachOf(lamp)!;
    expect(reach.at(beside)).toBe(1);
    expect(reach.at(behind)).toBe(0);
  });

  it('never lets a lamp occlude itself: its own body cells do not shadow the lamp or the floor at its foot', () => {
    const { world, cache } = room();
    const standing = lampAt([0.5, 5.5, 0.5], { base: [0, 4, 0], height: 2 });
    for (let y = 4; y < 6; y++) {
      world.setBlock(0, y, 0, wall);
    }
    const reach = cache.reachOf(standing)!;
    expect(reach.at([0.5, 4.5, 0.5])).toBe(1);
    expect(reach.at([1.5, 3.5, 0.5])).toBe(1);
    expect(reach.at([0.5, 3.5, 0.5])).toBe(1);
  });

  it('centres each ceiling lamp’s lit pool under that lamp, whatever its position or the lamps beside it', () => {
    const { world, cache } = room();
    for (let x = 0; x < 3 * CHUNK; x++) {
      for (let z = -6; z <= 6; z++) {
        world.setBlock(x, 9, z, wall);
      }
    }
    // Strip lights hang from the ceiling slab: a body two blocks long, the light inside its own cell.
    const lamps = [3, 9, 17].map((x) => lampAt([x + 0.5, 8.15, 0.5], { base: [x, 8, 0], height: 1 }));
    for (const strip of lamps) {
      world.setBlock(strip.body!.min[0], 8, 0, wall);
    }
    for (const strip of lamps) {
      const reach = cache.reachOf(strip)!;
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        expect(reach.at([strip.pos[0] + dx, 2.5, strip.pos[2] + dz])).toBe(1);
      }
    }
  });

  it('rebuilds a moving source only when its source cell changes, including negative cells', () => {
    const { cache } = room();
    const reachSource = {};
    const moving = { ...lampAt([-0.75, 4.5, 0.5]), reachSource };
    const before = cache.reachOf(moving)!;
    const within = { ...moving, pos: [-0.25, 4.5, 0.5] as Vec3 };
    expect(cache.isCurrent(within)).toBe(true);
    expect(cache.reachOf(within)).toBe(before);
    const across = { ...moving, pos: [0.25, 4.5, 0.5] as Vec3 };
    expect(cache.isCurrent(across)).toBe(false);
    expect(cache.reachOf(across)).not.toBe(before);
    cache.dispose();
  });

  it('updates a lit lamp the moment a wall goes up beside it', () => {
    const { world, cache } = room();
    expect(cache.reachOf(lamp)!.at(behind)).toBe(1);
    buildWallAt(world, 5);
    expect(cache.isCurrent(lamp)).toBe(false);
    expect(cache.reachOf(lamp)!.at(behind)).toBe(0);
    expect(cache.isCurrent(lamp)).toBe(true);
  });

  it('rebuilds a cached reach once its vehicle owner opens a part that blocked the lamp', () => {
    const { vehicles, id, low, high } = parkedHatchback();
    const blocks = (type: string) => Number(registry.items.get(type)?.vehicle?.obstruction.light ?? 0) > 0;
    const lid = vehicles
      .get(id)!
      .fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening && blocks(item.type))!;
    const occluders = VehicleOccupancy.of(registry, vehicles, scale.blockSize, 'light');
    const world = new World();
    // The lamp hangs at the vehicle, so its whole reach lies within this box.
    const reach = Math.ceil(TUNING.rangeMetres / scale.blockSize) + 2;
    loadBlocks(world, low.map((value) => value - reach) as Vec3, high.map((value) => value + reach) as Vec3);
    const blocking = withLightVehicles((x, y, z) => world.getBlock(x, y, z) !== 0, occluders);
    const cacheOf = () =>
      new LampReachCache(
        { world, entities: new BlockEntities(registry), occluders },
        blocking,
        scale.blockSize,
        TUNING,
      );
    // The lamp hangs beside the shut part: the free cell nearest the middle of the boxes opening it gives up.
    const key = ({ min, max }: { min: Vec3; max: Vec3 }) => `${min},${max}`;
    const shutBoxes = occluders.boxes();
    vehicles.setOpen(registry, id, lid.id, true);
    const opened = new Set(occluders.boxes().map(key));
    vehicles.setOpen(registry, id, lid.id, false);
    const left = shutBoxes.filter((box) => !opened.has(key(box)));
    const middle = [0, 1, 2].map(
      (axis) => left.reduce((sum, { min, max }) => sum + min[axis]! + max[axis]!, 0) / (2 * left.length),
    ) as Vec3;
    const distance = (cell: Vec3) => Math.hypot(...cell.map((value, axis) => value + 0.5 - middle[axis]!));
    const [lampCell] = cube(middle.map(Math.floor) as Vec3, 3)
      .filter(([x, y, z]) => !blocking(x, y, z))
      .sort((a, b) => distance(a) - distance(b));
    const partLamp = lampAt(lampCell!.map((value) => value + 0.5) as Vec3);
    const cache = cacheOf();
    try {
      const shut = cache.reachOf(partLamp)!.cells.slice();
      vehicles.setOpen(registry, id, lid.id, true);
      expect(cache.isCurrent(partLamp)).toBe(false);
      const fresh = cacheOf();
      const open = fresh.reachOf(partLamp)!.cells;
      fresh.dispose();
      expect(open).not.toEqual(shut);
      expect(cache.reachOf(partLamp)!.cells).toEqual(open);
    } finally {
      cache.dispose();
    }
  });

  it('restarts a lamp’s sight rays when its vehicle owner clears the line of sight outside the lamp’s cube', () => {
    const { vehicles, id, low } = parkedHatchback();
    const sight = VehicleOccupancy.of(registry, vehicles, scale.blockSize, 'sight');
    const occluders = VehicleOccupancy.of(registry, vehicles, scale.blockSize, 'light');
    // The sight run farthest along x: the rest of the vehicle lies between it and the camera, never by the lamp.
    const far = sight.boxes().reduce((best, run) => (run.max[0] > best.max[0] ? run : best));
    const [, rowY, rowZ] = far.min;
    const camera: Vec3 = [low[0] - 2 + 0.5, rowY + 0.5, rowZ + 0.5];
    // A lit receiver beside a wall block, so far past the run that the lamp's cube stops short of the vehicle.
    const receiver: Vec3 = [far.max[0] + 6, rowY, rowZ];
    const sightLamp = { ...lampAt([receiver[0] + 0.5, rowY + 1.5, rowZ + 0.5]), radius: 1.5 };
    const world = new World();
    loadBlocks(world, [camera[0] - 1, rowY - 6, rowZ - 6], [receiver[0] + 6, rowY + 6, rowZ + 6]);
    world.setBlock(receiver[0] + 1, rowY, rowZ, wall);
    const terrain: SolidAt = (x, y, z) => world.getBlock(x, y, z) !== 0;
    const cache = new LampReachCache(
      {
        world,
        entities: new BlockEntities(registry),
        occluders,
        isSightBlocking: (x, y, z) => terrain(x, y, z) || sight.isSolid(x, y, z),
      },
      withLightVehicles(terrain, occluders),
      scale.blockSize,
      TUNING,
    );
    const centre = receiver.map((value) => value + 0.5);
    const inView = (point: Vec3) => point.every((value, axis) => value === centre[axis]);
    const look = () => {
      cache.beginViewFrame(TUNING.viewRaysPerFrame);
      return cache.meetsView(sightLamp, camera, inView);
    };
    try {
      for (let frame = 0; frame < 100 && !cache.isCurrent(sightLamp, sightLamp.radius, 1, true); frame++) {
        look();
      }
      expect(cache.isCurrent(sightLamp, sightLamp.radius, 1, true)).toBe(true);
      expect(look()).toBe(false);
      vehicles.carry(id, { pose: IDENTITY_POSE, moving: true });
      expect(cache.isCurrent(sightLamp, sightLamp.radius, 1, true)).toBe(true);
      expect(look()).toBe(true);
    } finally {
      cache.dispose();
    }
  });

  it('rebuilds only the lamps within range of the changed block', () => {
    const { world, cache } = room();
    const distant = lampAt([lamp.pos[0] + 6 * CHUNK, lamp.pos[1], lamp.pos[2]]);
    cache.reachOf(lamp);
    const before = cache.reachOf(distant)!;
    buildWallAt(world, 5);
    expect(cache.isCurrent(lamp)).toBe(false);
    expect(cache.isCurrent(distant)).toBe(true);
    expect(cache.reachOf(distant)).toBe(before);
  });
});
