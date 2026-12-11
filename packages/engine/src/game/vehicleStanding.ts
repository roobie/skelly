import { bodyInTheWay } from '../core/blockEntities.ts';
import type { Vec3 } from '../core/coords.ts';
import type { Inventory } from '../core/inventory.ts';
import { type Body, bodyOverlapsBlock } from '../core/physics.ts';
import { VehicleParts } from '../core/vehicleParts.ts';
import { cellsOfBox } from '../core/vehicleProjection.ts';

export interface VehicleStandingOptions {
  readonly inventory: Inventory;
  readonly blockSize: number;
  /** The player's body among the bodies a build may not close around; undefined while it sits in a seat. */
  readonly player: () => Body | undefined;
  readonly others: () => Iterable<Body>;
}

/**
 * Stands each stopped build whose cells hold no body, as a door shuts only on a clear doorway. A build that stopped
 * around a body, or was put back where one now stands, stays passable until the body has left, since a cell that
 * turned solid around it would trap it. A body may idle in a build for long, so a waiting build's cells are kept
 * until the collection's journal names that build.
 */
export const vehicleStanding = ({ inventory, blockSize, player, others }: VehicleStandingOptions): (() => void) => {
  const { registry, vehicles } = inventory;
  const parts = VehicleParts.of(registry, vehicles, blockSize);
  const cells = new Map<number, readonly Vec3[]>();
  let seen = -1;
  const cellsOf = (vehicleId: number): readonly Vec3[] => {
    let found = cells.get(vehicleId);
    if (!found) {
      found = parts.boxesOf(vehicleId).flatMap((box) => [...cellsOfBox(box, blockSize)]);
      cells.set(vehicleId, found);
    }
    return found;
  };
  return () => {
    const changed = vehicles.changesSince(seen);
    if (changed) {
      for (const vehicleId of changed) {
        cells.delete(vehicleId);
      }
    } else {
      cells.clear();
    }
    seen = vehicles.revision;
    const bodies = [...others()];
    vehicles.settle((vehicleId) => {
      const claimed = cellsOf(vehicleId);
      return (
        bodyInTheWay((body) => claimed.some((cell) => bodyOverlapsBlock(body, cell)), player(), bodies) === undefined
      );
    });
  };
};
