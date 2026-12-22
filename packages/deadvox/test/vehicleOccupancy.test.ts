import { settleCell } from '@skelly/engine/internal/core/itemThrow.ts';
import { type BrickOut, brickHas, type SolidBricks } from '@skelly/engine/internal/core/solidBricks.ts';
import { spawnOverlappingSolidBlock } from '@skelly/engine/internal/core/spawnClearance.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import { IDENTITY_POSE } from '@skelly/engine/internal/core/vehiclePose.ts';
import { projectBuild } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { Inventory } from '@skelly/engine/inventory';
import { createSession, IDLE } from '@skelly/engine/session';
import {
  blockingBoxes,
  projectVehicleParts,
  VehicleInstances,
  type VehiclePartProjection,
} from '@skelly/engine/vehicles';
import {
  BlockEntities,
  bodyOverlapsTerrain,
  makeScale,
  type Vec3,
  World,
  worldBricks,
  worldSolid,
} from '@skelly/engine/world';
import { expect, it, vi } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { carriedAbout } from './parkedPoseSupport.ts';
import { createPlayerBody } from './playerFixture.ts';
import { near as rack, registry } from './stowedKitSupport.ts';

const scale = makeScale(0.5);

const cellsOf = ({ min, max }: { min: Readonly<Vec3>; max: Readonly<Vec3> }): Vec3[] => {
  const cells: Vec3[] = [];
  for (let y = Math.floor(min[1] / scale.blockSize); y < Math.ceil(max[1] / scale.blockSize); y += 1) {
    for (let z = Math.floor(min[2] / scale.blockSize); z < Math.ceil(max[2] / scale.blockSize); z += 1) {
      for (let x = Math.floor(min[0] / scale.blockSize); x < Math.ceil(max[0] / scale.blockSize); x += 1) {
        cells.push([x, y, z]);
      }
    }
  }
  return cells;
};

it('updates physical cells, bricks, navigation clearance and landing after an occupied fitting is removed', () => {
  const inventory = new Inventory(registry);
  const id = inventory.registerVehicle({
    blueprint: 'hatchback',
    placementKey: 'vehicle-occupancy',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const vehicle = inventory.vehicles.get(id)!;
  const parts = projectVehicleParts(registry, id, vehicle, scale.blockSize);
  const occupancy = new Map<string, number>();
  for (const part of parts) {
    for (const box of part.boxes) {
      for (const cell of cellsOf(box)) {
        const key = cell.join(',');
        occupancy.set(key, (occupancy.get(key) ?? 0) + 1);
      }
    }
  }
  const removed = parts.find((part) =>
    part.boxes.some((box) => cellsOf(box).some((candidate) => occupancy.get(candidate.join(',')) === 1)),
  );
  if (!removed) {
    throw new Error('Fixture vehicle has no independently occupied fitting cell');
  }
  const cell = removed.boxes.flatMap(cellsOf).find((candidate) => occupancy.get(candidate.join(',')) === 1)!;
  const world = new World();
  const entities = new BlockEntities(registry);
  const physical = { vehicles: inventory.vehicles, blockSize: scale.blockSize };
  const solid = worldSolid(world, registry, entities, physical);
  const bricks = worldBricks(world, registry, entities, physical);
  const brick: BrickOut = { lo: 0, hi: 0 };
  const [x, y, z] = cell;

  expect(solid(x, y, z)).toBe(true);
  expect(bricks.brick(x >> 2, y >> 2, z >> 2, brick)).toBe(true);
  expect(brickHas(brick, x & 3, y & 3, z & 3)).toBe(true);
  expect(spawnOverlappingSolidBlock([x + 0.5, y + 0.5, z + 0.5], { halfWidth: 0.1, height: 0.1 }, solid)).toEqual(cell);
  expect(settleCell(cell, scale.blockSize, -10, solid)).toBeUndefined();

  inventory.vehicles.replace(registry, id, {
    ...vehicle,
    fittings: vehicle.fittings.filter((fitting) => fitting.id !== removed.fittingId),
  });

  expect(solid(x, y, z)).toBe(false);
  bricks.brick(x >> 2, y >> 2, z >> 2, brick);
  expect(brickHas(brick, x & 3, y & 3, z & 3)).toBe(false);
  expect(
    spawnOverlappingSolidBlock([x + 0.5, y + 0.5, z + 0.5], { halfWidth: 0.1, height: 0.1 }, solid),
  ).toBeUndefined();
  expect(settleCell(cell, scale.blockSize, -10, solid)).toEqual(cell);
});

it('wires vehicle occupancy into session furniture placement and landing', () => {
  // A one-part build: taking its only part off is the player's way to end a build and free every cell it filled.
  const wheel = registry.items.get('wheel_205_55r16')!;
  const solo = {
    ...registry,
    vehicleBlueprints: new Map(registry.vehicleBlueprints).set('fixture_solo', {
      id: 'fixture_solo',
      name: 'Fixture solo',
      fittings: [
        {
          id: 'only',
          part: wheel.id,
          at: [0, 0, 0] as [number, number, number],
          supportedBy: [],
          service: {
            mount: wheel.vehicle!.mount!,
            timeGameMinutes: simToGameSeconds(BASE_CLOCK, simSeconds(1)),
            qualities: {},
          },
        },
      ],
    }),
  };
  const world = new World();
  const floor = registry.blockIds.get('planks')!;
  for (let x = -8; x <= 8; x += 1) {
    for (let z = -8; z <= 8; z += 1) {
      world.setBlock(x, 0, z, floor);
    }
  }
  const session = createSession({
    registry: solo,
    actorFigureFiles: stackActorFigureFiles(solo),
    world,
    isSolid: (_x, y, _z) => y === 0,
    isOpaque: () => false,
    scale,
    seed: 73,
    start: 43_200,
    spawn: [-20, 1, -20],
    ready: () => true,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
  });
  const { inventory } = session;
  const id = inventory.registerVehicle({
    blueprint: 'fixture_solo',
    placementKey: 'session-vehicle-placement',
    // A bare wheel is placed about its axle, so the build is raised to stand it clear of the floor block.
    origin: [0, 2, 0],
    facing: 'n',
  });
  const vehicle = inventory.vehicles.get(id)!;
  // The build's one part fills every cell it occupies, so any of them is freed when the build ends.
  const cell = projectVehicleParts(solo, id, vehicle, scale.blockSize)
    .flatMap((part) => part.boxes)
    .flatMap(cellsOf)
    .find(([, y]) => y > 0);
  if (!cell) {
    throw new Error('Fixture vehicle occupies no cell above the floor');
  }
  const crate = inventory.furnish({
    type: 'crate',
    pos: [-10, 1, -10],
    size: [...registry.furniture.get('crate')!.size],
    facing: 'n',
  })!;
  inventory.entities.lift(crate);
  inventory.canReach = () => true;
  const aimed: Vec3 = [cell[0] + Math.floor(crate.size[0] / 2), cell[1], cell[2] + Math.floor(crate.size[2] / 2)];

  expect(session.furniturePlacement(aimed)).toEqual({
    refusal: registry.ui.get(fixtureIds.ui)!.furnitureMoveMessages.taken,
  });
  expect(inventory.landing(cell)).toBeUndefined();

  const [only] = vehicle.fittings;
  expect(
    inventory.vehicleTransfer({
      kind: 'remove',
      vehicleId: id,
      fittingId: only!.id,
      itemUid: only!.item.uid,
      placement: only!,
      output: { kind: 'pile', pos: [-6, 1, -6] },
    }),
  ).toBeUndefined();
  expect(inventory.vehicles.get(id)).toBeUndefined();

  expect(session.furniturePlacement(aimed)).toEqual({ pos: expect.any(Array) });
  expect(inventory.landing(cell)).toBeDefined();
});

it('keeps glazing out of sight and light channels while applying its authored sound policy', () => {
  const inventory = new Inventory(registry);
  const id = inventory.registerVehicle({
    blueprint: 'hatchback',
    placementKey: 'vehicle-channel-policy',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const vehicle = inventory.vehicles.get(id)!;
  const parts = projectVehicleParts(registry, id, vehicle, scale.blockSize);
  const glazing = parts.find((part) => registry.items.get(part.item.type)?.vehicle?.capabilities.includes('glazing'));
  if (!glazing) {
    throw new Error('Fixture vehicle has no glazing');
  }
  const channelCell = glazing.boxes.flatMap(cellsOf).find((cell) => {
    const others = parts.filter((part) => part !== glazing).flatMap((part) => part.boxes.flatMap(cellsOf));
    return !others.some((other) => other.every((value, axis) => value === cell[axis]));
  });
  if (!channelCell) {
    throw new Error('Fixture glazing has no independent query cell');
  }
  const [x, y, z] = channelCell;
  const bodies = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize);
  const sight = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize, 'sight');
  const light = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize, 'light');
  const sound = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize, 'sound');

  expect(bodies.isSolid(x, y, z)).toBe(true);
  expect(sight.isSolid(x, y, z)).toBe(false);
  expect(light.isSolid(x, y, z)).toBe(false);
  expect(sound.isSolid(x, y, z)).toBe(registry.items.get(glazing.item.type)!.vehicle!.obstruction.sound);
});

it('invalidates a warmed opaque channel after a fitting disappears', () => {
  const inventory = new Inventory(registry);
  const id = inventory.registerVehicle({
    blueprint: 'hatchback',
    placementKey: 'vehicle-opaque-invalidation',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const vehicle = inventory.vehicles.get(id)!;
  const parts = projectVehicleParts(registry, id, vehicle, scale.blockSize);
  const cellKey = (at: readonly number[]) => at.join(',');
  // A removable opaque part and a cell only it fills, so its going is all that can clear the cell.
  const owned = parts.flatMap((part) => {
    if (
      registry.items.get(part.item.type)?.vehicle?.capabilities.includes('glazing') ||
      vehicle.fittings.some((fitting) => fitting.supportedBy.includes(part.fittingId))
    ) {
      return [];
    }
    const others = new Set(
      parts.filter((other) => other !== part).flatMap((other) => other.boxes.flatMap(cellsOf).map(cellKey)),
    );
    const own = part.boxes.flatMap(cellsOf).find((at) => !others.has(cellKey(at)));
    return own ? [{ part, cell: own }] : [];
  });
  if (owned.length === 0) {
    throw new Error('Fixture vehicle has no removable opaque part with a cell of its own');
  }
  const { part: opaque, cell } = owned[0]!;
  const sight = VehicleOccupancy.of(registry, inventory.vehicles, scale.blockSize, 'sight');
  expect(sight.isSolid(...cell)).toBe(true);
  inventory.vehicles.replace(registry, id, {
    ...vehicle,
    fittings: vehicle.fittings.filter(({ id: fittingId }) => fittingId !== opaque.fittingId),
  });
  expect(sight.isSolid(...cell)).toBe(false);
});

it('leaves a player body clear in an empty cell of vehicle space beside a solid part cell', () => {
  const inventory = new Inventory(registry);
  const id = inventory.registerVehicle({
    blueprint: 'hatchback',
    placementKey: 'vehicle-clear-space',
    origin: [0, 0, 0],
    facing: 'n',
  });
  const allCells = projectVehicleParts(registry, id, inventory.vehicles.get(id)!, scale.blockSize).flatMap((part) =>
    part.boxes.flatMap(cellsOf),
  );
  const min = allCells.reduce<Vec3>(
    (result, cell) => result.map((value, axis) => Math.min(value, cell[axis]!)) as Vec3,
    [...allCells[0]!],
  );
  const max = allCells.reduce<Vec3>(
    (result, cell) => result.map((value, axis) => Math.max(value, cell[axis]!)) as Vec3,
    [...allCells[0]!],
  );
  const solid = worldSolid(new World(), registry, inventory.entities, {
    vehicles: inventory.vehicles,
    blockSize: scale.blockSize,
  });
  const occupied = new Set(allCells.map((cell) => cell.join(',')));
  const bodyAt = ([x, y, z]: Readonly<Vec3>) => createPlayerBody(scale, x + 0.5, y, z + 0.5);
  const [minX, minY, minZ] = min;
  const [maxX, maxY, maxZ] = max;
  // The cells just outside a body's footprint, one per horizontal direction, at its feet, with the one-cell step toward each.
  const besideFootprint = (cell: Readonly<Vec3>): { part: Vec3; step: Vec3 }[] => {
    const { pos, halfWidth } = bodyAt(cell);
    const [x, y, z] = cell;
    const lo = (axis: 0 | 2) => Math.floor(pos[axis] - halfWidth) - 1;
    const hi = (axis: 0 | 2) => Math.ceil(pos[axis] + halfWidth);
    return [
      { part: [lo(0), y, z], step: [x - 1, y, z] },
      { part: [hi(0), y, z], step: [x + 1, y, z] },
      { part: [x, y, lo(2)], step: [x, y, z - 1] },
      { part: [x, y, hi(2)], step: [x, y, z + 1] },
    ];
  };
  let found: { clear: Vec3; part: Vec3; step: Vec3 } | undefined;
  for (let y = minY; y <= maxY && !found; y += 1) {
    for (let z = minZ; z <= maxZ && !found; z += 1) {
      for (let x = minX; x <= maxX && !found; x += 1) {
        const clear: Vec3 = [x, y, z];
        const beside = besideFootprint(clear).find(({ part }) => occupied.has(part.join(',')));
        if (beside && !occupied.has(clear.join(',')) && !bodyOverlapsTerrain(bodyAt(clear), solid)) {
          found = { clear, ...beside };
        }
      }
    }
  }
  expect(found, 'an empty cell in vehicle space with room for a player beside a part').toBeDefined();
  expect(solid(...found!.part)).toBe(true);
  expect(bodyOverlapsTerrain(bodyAt(found!.step), solid)).toBe(true);
});

/**
 * Two builds sharing cells and bricks, the one each trigger acts on and its neighbour, and one far off; and a build
 * with kit stowed in a rack beside them, with the rack's kit.
 */
const sharedFixture = () => {
  const inventory = new Inventory(registry);
  const { vehicles } = inventory;
  const register = (placementKey: string, origin: Vec3) =>
    inventory.registerVehicle({ blueprint: 'hatchback', placementKey, origin, facing: 'n' });
  const near = register('occupancy.near', [0, 0, 0]);
  const beside = register('occupancy.beside', [2, 0, 1]);
  const far = register('occupancy.far', [400, 0, 0]);
  const opening = vehicles
    .get(near)!
    .fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.opening !== undefined)!;
  const stowing = inventory.registerVehicle({
    blueprint: 'fixture_kit',
    placementKey: 'occupancy.stowing',
    origin: [0, 0, 12],
    facing: 'n',
  });
  const holder = vehicles.get(stowing)!.fittings.find(({ id }) => id === rack.id)!.item;
  return {
    inventory,
    vehicles,
    register,
    near,
    beside,
    far,
    opening,
    stowing,
    holder,
    kit: holder.pockets![0]![0]!.item,
  };
};
type SharedFixture = ReturnType<typeof sharedFixture>;

const CHANNELS = [undefined, 'sight', 'light'] as const;
type Channel = (typeof CHANNELS)[number];
const moved = (z: number) => ({ ...IDENTITY_POSE, translation: [0, 0, z] as Vec3 });

/** Kit stops what the part holding it does. */
const shareOn = (part: VehiclePartProjection, channel: Channel): number =>
  channel ? Number(registry.items.get(part.item.type)?.vehicle?.obstruction[channel] ?? 0) : 1;

/** Each cell every standing build blocks on a channel, rasterized afresh: its owners and the share each stops. */
const freshCells = (vehicles: VehicleInstances, channel: Channel) => {
  const cells = new Map<string, Map<number, number>>();
  const standing = [...vehicles.records].flatMap(([id]) => (vehicles.stands(id) ? [id] : []));
  for (const part of standing.flatMap((id) => projectBuild(registry, vehicles, scale.blockSize, id))) {
    const share = shareOn(part, channel);
    for (const key of share > 0
      ? blockingBoxes(part)
          .flatMap(cellsOf)
          .map((cell) => cell.join(','))
      : []) {
      const owners = cells.get(key) ?? new Map<number, number>();
      owners.set(part.vehicleId, Math.max(owners.get(part.vehicleId) ?? 0, share));
      cells.set(key, owners);
    }
  }
  return cells;
};

/** The same builds standing as they do now, in a collection no occupancy has seen. */
const freshCopy = (vehicles: VehicleInstances): VehicleInstances => {
  const copy = new VehicleInstances();
  copy.restoreState(registry, vehicles.snapshotState());
  return copy;
};

/**
 * The occupancy's cells with their shares, which build blocks each, and its runs, beside what a fresh rasterization
 * finds.
 */
const againstFresh = (vehicles: VehicleInstances, channel: Channel, ids: readonly number[]) => {
  const occupancy = VehicleOccupancy.of(registry, vehicles, scale.blockSize, channel);
  const fresh = freshCells(vehicles, channel);
  const owned = (blocks: (id: number, cell: Vec3, owners: Map<number, number>) => boolean) =>
    [...fresh].flatMap(([key, owners]) =>
      ids.flatMap((id) => (blocks(id, key.split(',').map(Number) as Vec3, owners) ? [`${id} at ${key}`] : [])),
    );
  return {
    actual: {
      cells: new Map(
        occupancy.boxes().flatMap(({ min, max, shade }) =>
          cellsOf({
            min: min.map((value) => value * scale.blockSize) as Vec3,
            max: max.map((value) => value * scale.blockSize) as Vec3,
          }).map((cell) => [cell.join(','), shade] as const),
        ),
      ),
      owners: owned((id, cell) => occupancy.isSolidFor(id, ...cell)),
      runs: occupancy.boxes(),
    },
    expected: {
      cells: new Map([...fresh].map(([key, owners]) => [key, Math.max(...owners.values())])),
      owners: owned((id, _cell, owners) => owners.has(id)),
      runs: VehicleOccupancy.of(registry, freshCopy(vehicles), scale.blockSize, channel).boxes(),
    },
  };
};

/** Each brick holding a cell in `keys`, as `bricks` reads it and as bricks built afresh do. */
const bricksAgainstFresh = (bricks: SolidBricks, vehicles: VehicleInstances, keys: readonly string[]) => {
  const fresh = worldBricks(new World(), registry, undefined, {
    vehicles: freshCopy(vehicles),
    blockSize: scale.blockSize,
  });
  const brickKeys = [
    ...new Set(
      keys.map((key) =>
        key
          .split(',')
          .map((value) => Number(value) >> 2)
          .join(','),
      ),
    ),
  ];
  const read = (source: SolidBricks) =>
    new Map(
      brickKeys.map((key) => {
        const out: BrickOut = { lo: 0, hi: 0 };
        source.brick(...(key.split(',').map(Number) as Vec3), out);
        return [key, out];
      }),
    );
  return { actual: read(bricks), expected: read(fresh) };
};

it.each<{ trigger: string; setup?: (f: SharedFixture) => void; act: (f: SharedFixture) => number }>([
  {
    trigger: 'a part swings open',
    act: ({ vehicles, near, opening }) => {
      vehicles.setOpen(registry, near, opening.id, true);
      return near;
    },
  },
  {
    trigger: 'a build drives off',
    act: ({ vehicles, near }) => {
      vehicles.carry(near, { pose: moved(20), moving: true });
      return near;
    },
  },
  {
    trigger: 'a stopped build comes to stand',
    setup: ({ vehicles, near }) => vehicles.carry(near, { pose: moved(20), moving: false }),
    act: ({ vehicles, near }) => {
      vehicles.settle(() => true);
      return near;
    },
  },
  { trigger: 'a build is added', act: ({ register }) => register('occupancy.added', [1, 0, -1]) },
  {
    trigger: 'kit is taken out of a slot',
    act: ({ inventory, stowing, kit }) => {
      expect(inventory.move(kit, { kind: 'hand', side: 'right' }).ok).toBe(true);
      return stowing;
    },
  },
  {
    trigger: 'kit is stowed in a slot',
    setup: ({ inventory, kit }) => inventory.move(kit, { kind: 'hand', side: 'right' }),
    act: ({ inventory, stowing, holder, kit }) => {
      expect(inventory.move(kit, { kind: 'pocket', owner: holder, pocket: 0 }).ok).toBe(true);
      return stowing;
    },
  },
  {
    trigger: 'a build is retired',
    act: ({ vehicles, near }) => {
      vehicles.end(near);
      return near;
    },
  },
])('rasterizes only the build $trigger changes, and matches a fresh rasterization', ({ setup, act }) => {
  const f = sharedFixture();
  expect(
    [...freshCells(f.vehicles, undefined).values()].some((owners) => owners.has(f.beside) && owners.size > 1),
    'the neighbour shares cells',
  ).toBe(true);
  setup?.(f);
  const bricks = worldBricks(new World(), registry, undefined, { vehicles: f.vehicles, blockSize: scale.blockSize });
  const occupancies = CHANNELS.map((channel) => VehicleOccupancy.of(registry, f.vehicles, scale.blockSize, channel));
  for (const occupancy of occupancies) {
    occupancy.boxes();
  }
  const before = occupancies.map((occupancy) => occupancy.version);
  const brick: BrickOut = { lo: 0, hi: 0 };
  bricks.brick(0, 0, 0, brick);
  const blocked = freshCells(f.vehicles, undefined);

  const touched = act(f);
  const get = vi.spyOn(f.vehicles, 'get');
  const after = occupancies.map((occupancy) => occupancy.version);
  bricks.brick(0, 0, 0, brick);
  const askedFor = get.mock.calls.map(([id]) => id);
  get.mockRestore();

  expect(askedFor, 'the touched build is rasterized again').toContain(touched);
  expect(askedFor, 'the far build is not rasterized again').not.toContain(f.far);
  expect(askedFor, 'the build sharing cells is not rasterized again').not.toContain(f.beside);
  expect(
    after.every((version, at) => version > before[at]!),
    'every channel moves on',
  ).toBe(true);
  const ids = [...new Set([f.near, f.beside, f.far, ...[...f.vehicles.records].map(([id]) => id)])];
  for (const channel of CHANNELS) {
    const { actual, expected } = againstFresh(f.vehicles, channel, ids);
    expect(actual, `${channel ?? 'body'} as a fresh rasterization finds it`).toEqual(expected);
  }
  const { actual, expected } = bricksAgainstFresh(bricks, f.vehicles, [
    ...blocked.keys(),
    ...freshCells(f.vehicles, undefined).keys(),
  ]);
  expect(actual, 'bricks as built afresh').toEqual(expected);
});

it('keeps a cell that two builds at odd angles share until neither stands in it', () => {
  const { vehicles, near, beside } = sharedFixture();
  vehicles.carry(near, { pose: carriedAbout([0, 0, 0], { yaw: 0.7 }), moving: false });
  vehicles.carry(beside, { pose: carriedAbout([0, 0, 0], { yaw: 0.9 }), moving: false });
  vehicles.settle(() => true);
  const shared = [...freshCells(vehicles, undefined)].flatMap(([key, owners]) =>
    owners.has(near) && owners.has(beside) ? [key.split(',').map(Number) as Vec3] : [],
  );
  expect(shared.length, 'the two share cells').toBeGreaterThan(0);
  const occupancy = VehicleOccupancy.of(registry, vehicles, scale.blockSize);
  expect(shared.every((cell) => occupancy.isSolid(...cell))).toBe(true);

  vehicles.end(near);

  expect(shared.every((cell) => occupancy.isSolid(...cell))).toBe(true);
  const { actual, expected } = againstFresh(vehicles, undefined, [near, beside]);
  expect(actual).toEqual(expected);
});
