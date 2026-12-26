import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { createColumnSupply } from './columnSupply.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import { type PileMove, pilesWhere, planVehicleRemovalPiles } from './furnitureMove.ts';
import type { Inventory, VehicleTransfer } from './inventory.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { VehicleOccupancy } from './vehicleOccupancy.ts';
import { blockingBoxes, projectBuild } from './vehicleProjection.ts';

interface RemovalContext {
  readonly terrain: CanonicalTerrain;
  readonly supply: ReturnType<ReturnType<typeof createColumnSupply>['project']>;
  readonly blockSize: number;
  readonly feet: Vec3;
}

const expanded = Symbol('vehicle removal supply expanded');

/** What a pile falls onto once the builds stand as `vehicles` has them. */
const solidAfter = ({ terrain, supply, blockSize }: RemovalContext, vehicles: VehicleInstances) => {
  const { minCy, maxCy } = terrain.terrain.scale;
  const { registry } = supply.inventory;
  const occupancy = VehicleOccupancy.of(registry, vehicles, blockSize);
  return (x: number, y: number, z: number): boolean => {
    if (y < minCy * CHUNK || y >= (maxCy + 1) * CHUNK) {
      return false;
    }
    if (supply.readColumn(toChunk(x), toChunk(z))) {
      throw expanded;
    }
    return registry.blocks[terrain.getBlock(x, y, z)]!.solid || occupancy.isSolid(x, y, z);
  };
};

/** The planned moves of the piles, as `live` holds what moves; a part that comes off lies in no pile yet. */
const loadMoves = (live: Inventory, plan: readonly PileMove[]): PileMove[] => {
  const piled = new Map(
    [...live.piles.values()].flatMap(({ items }) => items.map((placed) => [placed.item.uid, placed])),
  );
  return plan.map((move) => {
    const placed = piled.get(move.placed.item.uid);
    if (!placed) {
      throw new Error('Missing admitted vehicle load');
    }
    return { ...move, placed };
  });
};

/** Runs an admitted transfer on a projection, then on the game. */
const commit = (
  { terrain, supply }: RemovalContext,
  revision: number,
  apply: (live: Inventory) => string | undefined,
): string | undefined => {
  const refusal = apply(supply.inventory.project());
  if (refusal) {
    return refusal;
  }
  supply.publish(
    revision,
    (cx, cz) => terrain.ensureColumn(cx, cz),
    (live) => {
      if (apply(live)) {
        throw new Error('Admitted vehicle transfer failed');
      }
    },
  );
  return undefined;
};

const attemptRemoval = (context: RemovalContext, request: VehicleTransfer): string | undefined => {
  const { terrain, supply, blockSize, feet } = context;
  const { revision } = supply;
  if (supply.readColumn(toChunk(feet[0]), toChunk(feet[2]))) {
    throw expanded;
  }
  const { inventory } = supply;
  const vehicle = inventory.vehicles.get(request.vehicleId);
  const fitting = vehicle?.fittings.find(
    (entry) => entry.id === request.fittingId && entry.item.uid === request.itemUid,
  );
  if (!(vehicle && fitting)) {
    return coreMessage(inventory.registry, 'gone');
  }
  const part = projectBuild(inventory.registry, inventory.vehicles, blockSize, request.vehicleId).find(
    (entry) => entry.fittingId === request.fittingId,
  )!;
  // The kit leaves with its part, so piles resting on either may fall.
  const boxes = blockingBoxes(part).map(({ min, max }) => {
    const pos = min.map((value) => Math.floor(value / blockSize)) as Vec3;
    const size = max.map((value, axis) => Math.ceil(value / blockSize) - pos[axis]!) as Vec3;
    if (supply.read({ x0: pos[0], x1: pos[0] + size[0], z0: pos[2], z1: pos[2] + size[2] })) {
      throw expanded;
    }
    return { pos, size };
  });
  const after = inventory.project();
  const afterVehicle = after.vehicles.get(request.vehicleId)!;
  const kept = afterVehicle.fittings.filter((entry) => entry.id !== fitting.id);
  try {
    // The last part out ends the build, as `Inventory.vehicleTransfer` does on completion.
    if (kept.length === 0) {
      after.vehicles.end(request.vehicleId);
    } else {
      after.vehicles.replace(inventory.registry, request.vehicleId, { ...afterVehicle, fittings: kept });
    }
  } catch {
    return coreMessage(inventory.registry, 'partSupportsOthers');
  }
  const moving = request.carried !== undefined && kept.length > 0;
  if (moving) {
    // The part lands clear of the car as it will lie.
    after.vehicles.carry(request.vehicleId, { pose: request.carried!, moving: false });
    after.vehicles.settle(() => true);
  }
  const { keepClear } = request;
  const plan = planVehicleRemovalPiles(
    {
      inventory,
      feet,
      minY: terrain.terrain.scale.minCy * CHUNK,
      terrainSolid: solidAfter(context, after.vehicles),
      ...(keepClear ? { keepClear } : {}),
    },
    boxes,
    fitting.item,
    moving && keepClear ? pilesWhere(inventory, keepClear) : [],
  );
  if (plan === 'noGround') {
    return coreMessage(inventory.registry, 'noLanding');
  }
  if (!plan) {
    return coreMessage(inventory.registry, 'noRoom');
  }
  const output = plan.find(({ placed }) => placed.item.uid === request.itemUid)!;
  const loads = plan.filter((move) => move !== output);
  return commit(context, revision, (live) => {
    live.shiftPiles(loadMoves(live, loads));
    return live.vehicleTransfer({
      ...request,
      output: { kind: 'pile', pos: output.to, at: output.at, reserved: true },
    });
  });
};

/** A fit that raises a car with things on or under it, which are laid clear of it first. */
const attemptFit = (context: RemovalContext, request: VehicleTransfer): string | undefined => {
  const { terrain, supply, feet } = context;
  const { revision } = supply;
  if (supply.readColumn(toChunk(feet[0]), toChunk(feet[2]))) {
    throw expanded;
  }
  const { inventory } = supply;
  const after = inventory.project();
  const refused = after.vehicleTransfer(request);
  if (refused) {
    return refused;
  }
  after.vehicles.settle(() => true);
  const keepClear = request.keepClear!;
  const plan = planVehicleRemovalPiles(
    {
      inventory,
      feet,
      minY: terrain.terrain.scale.minCy * CHUNK,
      terrainSolid: solidAfter(context, after.vehicles),
      keepClear,
    },
    [],
    undefined,
    pilesWhere(inventory, keepClear),
  );
  if (!Array.isArray(plan)) {
    return coreMessage(inventory.registry, 'carClearFirst');
  }
  return commit(context, revision, (live) => {
    live.shiftPiles(loadMoves(live, plan));
    return live.vehicleTransfer(request);
  });
};

const complete = (
  attempt: (context: RemovalContext, request: VehicleTransfer) => string | undefined,
  context: RemovalContext,
  request: VehicleTransfer,
): string | undefined => {
  for (;;) {
    try {
      return attempt(context, request);
    } catch (error) {
      // Expansion rebuilds projected owners; incomplete touched terrain is not air and must abort before transfer.
      if (error !== expanded) {
        throw error;
      }
    }
  }
};

/** Player completion owns physical settling; the inventory transfer remains a mechanical primitive. */
export const completeVehicleRemoval = (context: RemovalContext, request: VehicleTransfer): string | undefined =>
  complete(attemptRemoval, context, request);

/** The same for a fit that raises a car with things to lay clear of it. */
export const completeVehicleLift = (context: RemovalContext, request: VehicleTransfer): string | undefined =>
  complete(attemptFit, context, request);
