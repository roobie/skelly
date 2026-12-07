import { bodyInTheWay } from '../core/blockEntities.ts';
import type { Inventory } from '../core/inventory.ts';
import { type Body, bodyOverlapsBlock } from '../core/physics.ts';
import { buildCells } from '../core/vehicleProjection.ts';

export interface VehicleStandingOptions {
  readonly inventory: Inventory;
  readonly blockSize: number;
  readonly player: () => Body;
  readonly others: () => Iterable<Body>;
}

/**
 * Stands each stopped build whose cells hold no body, as a door shuts only on a clear doorway. A build that stopped
 * around a body, or was put back where one now stands, stays passable until the body has left, since a cell that
 * turned solid around it would trap it.
 */
export const settleVehicles = ({ inventory, blockSize, player, others }: VehicleStandingOptions): void => {
  const { registry, vehicles } = inventory;
  vehicles.settle((vehicleId) => {
    const cells = buildCells(registry, vehicles, blockSize, vehicleId);
    return (
      bodyInTheWay((body) => cells.some((cell) => bodyOverlapsBlock(body, cell)), player(), others()) === undefined
    );
  });
};
