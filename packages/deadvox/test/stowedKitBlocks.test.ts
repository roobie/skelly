import { actionText } from '@skelly/engine/internal/core/actionText.ts';
import { pickInteractionTarget } from '@skelly/engine/internal/core/interactionPick.ts';
import { bodyOverlapsPieces } from '@skelly/engine/internal/core/physics.ts';
import { traceShot } from '@skelly/engine/internal/core/shotTrace.ts';
import { type VehicleObstructionChannel, VehicleOccupancy } from '@skelly/engine/internal/core/vehicleOccupancy.ts';
import {
  cellsOfBox,
  parkedBoxes,
  projectBuild,
  seatedKitCells,
  seatedKitHulls,
} from '@skelly/engine/internal/core/vehicleProjection.ts';
import { blockingBoxes, VehicleParts } from '@skelly/engine/vehicles';
import { BlockEntities, bodyOverlapsTerrain, CHUNK, type Vec3, World, worldSolid } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { describe, expect, it } from 'vitest';
import { createRuntime, fixtureActorColumn, scale } from './snapshotTestSupport.ts';
import { near, parkedFixture, registry, slot } from './stowedKitSupport.ts';
import { hullRegistry } from './vehicleHullSupport.ts';

const BLOCK = 0.5;
const CHANNELS: readonly (VehicleObstructionChannel | undefined)[] = [undefined, 'sight', 'light', 'sound', 'combat'];
const key = (cell: Readonly<Vec3>) => cell.join(',');
const cellsOf = (boxes: readonly ModelBox[]): Map<string, Vec3> =>
  new Map(boxes.flatMap((box) => [...cellsOfBox(box, BLOCK)].map((cell) => [key(cell), cell] as const)));
const AXES: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * The fixture parked with its near rack's kit stowed, a cell only that kit blocks, and a straight way in to it along
 * an axis through cells nothing of the build blocks, from which a walker, a shot and a look come at it.
 */
const kitAlone = () => {
  const fixture = parkedFixture();
  const { inventory, id } = fixture;
  const parts = projectBuild(registry, inventory.vehicles, BLOCK, id);
  const rack = parts.find(({ fittingId }) => fittingId === near.id)!;
  const kit = rack.stowed.find((stowed) => stowed.slot === slot.id)!;
  const rest = cellsOf([
    ...parts.flatMap(({ boxes }) => boxes),
    ...parts.flatMap(({ stowed }) => stowed.filter((other) => other !== kit).flatMap(({ boxes }) => boxes)),
  ]);
  const every = cellsOf(parts.flatMap(blockingBoxes));
  const ways = [...cellsOf(kit.boxes).values()]
    .filter((own) => !rest.has(key(own)))
    .flatMap((own) =>
      AXES.filter((along) =>
        [1, 2, 3].every((step) => !every.has(key(own.map((value, at) => value + along[at]! * step) as Vec3))),
      ).map((along) => ({ cell: own, axis: along })),
    );
  // Without a cell of the kit's own, reached from outside the build, the cases below would prove nothing.
  if (ways.length === 0) {
    throw new Error('The fixture kit has no cell of its own reached from outside the build');
  }
  const { cell, axis } = ways[0]!;
  // A point of the kit in that cell, in blocks: the middle of where one of its boxes meets the cell.
  const box = kit.boxes.find((each) => [...cellsOfBox(each, BLOCK)].some((other) => key(other) === key(cell)))!;
  const centre = cell.map(
    (value, at) => (Math.max(value, box.min[at]! / BLOCK) + Math.min(value + 1, box.max[at]! / BLOCK)) / 2,
  ) as Vec3;
  const outside = centre.map((value, at) => value + axis[at]! * 3) as Vec3;
  const inward = axis.map((value) => -value) as Vec3;
  return { ...fixture, rack, cell, centre, outside, inward };
};

describe('stowed kit blocks and is picked', () => {
  it('blocks a walker, a shot and every channel in its own cells, and is picked as itself, until taken out', () => {
    const { inventory, id, rack, cell, centre, outside, inward, kitIn } = kitAlone();
    const { vehicles } = inventory;
    const solid = worldSolid(new World(), registry, new BlockEntities(registry), { vehicles, blockSize: BLOCK });
    const walker = { pos: [centre[0], centre[1] - 0.05, centre[2]] as Vec3, halfWidth: 0.05, height: 0.1 };
    const shot = () => traceShot(outside, [inward], 4, solid)[0]!.hit?.block;
    const pick = () =>
      pickInteractionTarget({
        inventory,
        entities: inventory.entities,
        origin: outside,
        direction: inward,
        maxDistance: 4,
        blockSize: BLOCK,
        worldSeed: 1,
        isSolid: () => false,
        isOpaque: () => false,
        hasModel: () => false,
        vehicleParts: VehicleParts.of(registry, vehicles, BLOCK).partsOf(id),
      });
    const occupancies = CHANNELS.map((channel) => VehicleOccupancy.of(registry, vehicles, BLOCK, channel));

    expect(bodyOverlapsTerrain(walker as Parameters<typeof bodyOverlapsTerrain>[0], solid)).toBe(true);
    expect(shot()).toEqual(cell);
    for (const occupancy of occupancies) {
      expect(occupancy.isSolid(...cell)).toBe(occupancy.shareOf(rack) > 0);
    }
    expect(pick()).toMatchObject({ kind: 'vehicle', vehicleId: id, fittingId: near.id, slot: slot.id });

    expect(inventory.move(kitIn(near.id), { kind: 'hand', side: 'right' }).ok).toBe(true);

    expect(bodyOverlapsTerrain(walker as Parameters<typeof bodyOverlapsTerrain>[0], solid)).toBe(false);
    expect(shot()).not.toEqual(cell);
    for (const occupancy of occupancies) {
      expect(occupancy.isSolid(...cell)).toBe(false);
    }
    expect(pick() ?? {}).not.toMatchObject({ fittingId: near.id, slot: slot.id });
  });

  it('is in the ground a layout keeps clear for the parked build that comes with it', () => {
    const origin: Vec3 = [3, 7, -2];
    const { inventory, id } = parkedFixture('fixture_kit', origin);
    const parked = cellsOf(
      parkedBoxes(registry, {
        blueprint: 'fixture_kit',
        position: origin.map((value) => value * BLOCK) as Vec3,
        facing: 'e',
      }),
    );
    const blocked = [...cellsOf(projectBuild(registry, inventory.vehicles, BLOCK, id).flatMap(blockingBoxes)).keys()];
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.filter((cell) => !parked.has(cell))).toEqual([]);
  });

  it('is not stowed onto the player standing where it would block, and is once the player has stepped clear', () => {
    const spawn: Vec3 = [
      fixtureActorColumn[0] * CHUNK + 8.5,
      (scale.maxCy - 1) * CHUNK + 1.0001,
      fixtureActorColumn[1] * CHUNK + 8.5,
    ];
    const hulled = hullRegistry();
    const runtime = createRuntime(undefined, false, undefined, { registry: hulled, spawn });
    const { inventory, player } = runtime;
    const vehicleId = inventory.registerVehicle({
      placementKey: 'fixture.kit',
      blueprint: 'fixture_kit',
      origin: [spawn[0] + 1, spawn[1], spawn[2]],
      facing: 'n',
    });
    const holder = inventory.vehicles.get(vehicleId)!.fittings.find(({ id }) => id === near.id)!.item;
    const kit = holder.pockets![0]![0]!.item;
    const back = { kind: 'pocket', owner: holder, pocket: 0 } as const;
    const kitCells = seatedKitCells(hulled, inventory.vehicles, scale.blockSize, {
      vehicleId,
      fittingId: near.id,
      slot: slot.id,
      type: kit.type,
    });
    const kitHulls = seatedKitHulls(hulled, inventory.vehicles, scale.blockSize, {
      vehicleId,
      fittingId: near.id,
      slot: slot.id,
      type: kit.type,
    });
    const standIn = (cell: Readonly<Vec3>) => {
      player.body.pos = [cell[0] + 0.5, cell[1], cell[2] + 0.5];
    };
    const stowedIn = VehicleOccupancy.of(hulled, inventory.vehicles, scale.blockSize);
    const clearOf = (cell: Readonly<Vec3>): boolean => {
      standIn(cell);
      return !(
        bodyOverlapsPieces(player.body, kitHulls, scale.blockSize) ||
        bodyOverlapsTerrain(
          player.body,
          (x, y, z) => stowedIn.isSolid(x, y, z) || runtime.world.getBlock(x, y, z) !== 0,
        )
      );
    };
    // A place a few cells out from the kit, clear of the build and of everything the kit would block.
    const clear = kitCells
      .flatMap((cell) =>
        [2, 3, 4, 5, 6].flatMap((step) =>
          AXES.map((axis) => cell.map((value, at) => value + axis[at]! * step) as Vec3),
        ),
      )
      .find(clearOf);
    expect(clear, 'a place within reach clear of every cell the kit would block').toBeDefined();
    standIn(clear!);
    // Taken out into an emptied hand, so stowing it back needs only the build in reach.
    const hand = { kind: 'hand', side: 'right' } as const;
    const held = inventory.hands.right;
    if (held) {
      expect(inventory.move(held, { kind: 'pile', pos: player.body.pos.map(Math.floor) as Vec3 }).ok).toBe(true);
    }
    expect(inventory.move(kit, hand).ok).toBe(true);
    const buildHulls = VehicleParts.of(hulled, inventory.vehicles, scale.blockSize).hullsOf(vehicleId);
    // Only the kit's pieces are what stops the player here: the build's own pieces would refuse the move anyway.
    const blocking = kitHulls.find(({ bounds: { min, max } }) => {
      player.body.pos = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2].map(
        (metres) => metres / scale.blockSize,
      ) as Vec3;
      return (
        bodyOverlapsPieces(player.body, kitHulls, scale.blockSize) &&
        !bodyOverlapsPieces(player.body, buildHulls, scale.blockSize)
      );
    });
    expect(blocking, 'a piece of the kit that nothing else of the build overlaps').toBeDefined();

    expect(inventory.move(kit, back)).toEqual({ ok: false, reason: actionText(hulled).vehicleParts.inTheWay.player });
    expect(inventory.hands.right).toBe(kit);

    standIn(clear!);
    expect(inventory.move(kit, back).ok).toBe(true);
  });
});
