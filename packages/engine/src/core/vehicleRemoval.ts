import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { sizedAs } from './cargoSpace.ts';
import type { createColumnSupply } from './columnSupply.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import type { PileMove } from './furnitureMove.ts';
import type { Inventory, VehicleTransfer } from './inventory.ts';
import { copyVehicleWorkPlacement, siteWiring, type VehicleInstance } from './vehicleInstances.ts';
import { planLaying } from './vehicleLaying.ts';

interface TransferContext {
  readonly terrain: CanonicalTerrain;
  readonly supply: ReturnType<ReturnType<typeof createColumnSupply>['project']>;
  readonly blockSize: number;
  readonly feet: Vec3;
  /** Whether the player can pick up what lies in a cell, by the game's own reach. */
  readonly reachable: (pos: Readonly<Vec3>) => boolean;
}

const expanded = Symbol('vehicle removal supply expanded');

/** The terrain a pile falls onto, with every column it reads furnished first. */
const furnishedTerrain = ({ terrain, supply }: TransferContext) => {
  const { minCy, maxCy } = terrain.terrain.scale;
  const { registry } = supply.inventory;
  return (x: number, y: number, z: number): boolean => {
    if (y < minCy * CHUNK || y >= (maxCy + 1) * CHUNK) {
      return false;
    }
    if (supply.readColumn(toChunk(x), toChunk(z))) {
      throw expanded;
    }
    return registry.blocks[terrain.getBlock(x, y, z)]!.solid;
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
  { terrain, supply }: TransferContext,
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

/** The fittings the transfer leaves the build with, or why it can't be made at all. */
const fittingsAfter = (
  inventory: Inventory,
  { kind, vehicleId, fittingId, itemUid, placement }: VehicleTransfer,
): VehicleInstance['fittings'] | string => {
  const vehicle = inventory.vehicles.get(vehicleId);
  if (kind === 'remove') {
    if (!vehicle?.fittings.some((fitting) => fitting.id === fittingId && fitting.item.uid === itemUid)) {
      return coreMessage(inventory.registry, 'gone');
    }
    return vehicle.fittings.some(({ supportedBy }) => supportedBy.includes(fittingId))
      ? coreMessage(inventory.registry, 'partSupportsOthers')
      : vehicle.fittings.filter(({ id }) => id !== fittingId);
  }
  const item = inventory.itemByUid(itemUid);
  if (!(vehicle && item)) {
    return coreMessage(inventory.registry, 'gone');
  }
  const site = vehicle.sites.find(({ id }) => id === fittingId);
  return [
    ...vehicle.fittings,
    {
      id: fittingId,
      ...copyVehicleWorkPlacement(placement),
      ...(site ? siteWiring(site) : {}),
      item: sizedAs(item, placement.cargo),
    },
  ];
};

const attempt = (context: TransferContext, request: VehicleTransfer): string | undefined => {
  const { terrain, supply, blockSize, feet, reachable } = context;
  const { revision } = supply;
  if (supply.readColumn(toChunk(feet[0]), toChunk(feet[2]))) {
    throw expanded;
  }
  const { inventory } = supply;
  const after = fittingsAfter(inventory, request);
  if (typeof after === 'string') {
    return after;
  }
  const { plan } = planLaying(
    {
      inventory,
      solid: furnishedTerrain(context),
      floorY: terrain.terrain.scale.minCy * CHUNK,
      blockSize,
      feet,
      reachable,
      // The kit leaves with its part, so piles resting on either may fall.
      readBox: (pos, size) => {
        if (supply.read({ x0: pos[0], x1: pos[0] + size[0], z0: pos[2], z1: pos[2] + size[2] })) {
          throw expanded;
        }
      },
    },
    { vehicleId: request.vehicleId, after, carried: request.carried, keepClear: request.keepClear },
  );
  if (typeof plan === 'string') {
    return plan;
  }
  const output = plan.find(({ placed }) => placed.item.uid === request.itemUid);
  const loads = plan.filter((move) => move !== output);
  return commit(context, revision, (live) => {
    live.shiftPiles(loadMoves(live, loads));
    return live.vehicleTransfer(
      request.kind === 'remove' && output
        ? { ...request, output: { kind: 'pile', pos: output.to, at: output.at, reserved: true } }
        : request,
    );
  });
};

/** Player completion owns physical settling; the inventory transfer remains a mechanical primitive. */
export const completeVehiclePart = (context: TransferContext, request: VehicleTransfer): string | undefined => {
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
