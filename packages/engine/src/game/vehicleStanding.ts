import { bodyInTheWay } from '../core/blockEntities.ts';
import type { Inventory } from '../core/inventory.ts';
import { type Body, bodyOverlapsPieces } from '../core/physics.ts';
import { VehicleParts } from '../core/vehicleParts.ts';

export interface VehicleStandingOptions {
  readonly inventory: Inventory;
  readonly blockSize: number;
  /** The player's body among the bodies a build may not close around; undefined while it sits in a seat. */
  readonly player: () => Body | undefined;
  readonly others: () => Iterable<Body>;
}

/**
 * Stands each stopped build whose pieces hold no body, as a door shuts only on a clear doorway. A build that stopped
 * around a body, or was put back where one now stands, stays passable until the body has left, since a piece that
 * turned solid around it would trap it. The pieces are what bodies walk against, so a body clear of them is no
 * obstruction however near the build's cells it stands.
 */
export const vehicleStanding = ({ inventory, blockSize, player, others }: VehicleStandingOptions): (() => void) => {
  const { registry, vehicles } = inventory;
  const parts = VehicleParts.of(registry, vehicles, blockSize);
  return () => {
    const bodies = [...others()];
    vehicles.settle(
      (vehicleId) =>
        bodyInTheWay((body) => bodyOverlapsPieces(body, parts.hullsOf(vehicleId), blockSize), player(), bodies) ===
        undefined,
    );
  };
};
