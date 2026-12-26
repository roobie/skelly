import {
  type LayoutVehicle,
  type ParkingSite,
  registerLayoutVehicles,
  resolveLayoutVehicles,
} from '@skelly/engine/internal/game/layoutVehicles.ts';
import type { Inventory } from '@skelly/engine/inventory';

/** Parks a site's vehicles as the game does: resolved as world setup resolves them, then built as the session builds. */
export const parkVehicles = (
  inventory: Inventory,
  vehicles: readonly LayoutVehicle[],
  blockSize: number,
  site: Partial<ParkingSite> = {},
): void => {
  const { seed = 0 } = inventory.entities;
  registerLayoutVehicles(
    inventory,
    resolveLayoutVehicles(inventory.registry, vehicles, { blockSize, seed, ...site }).vehicles,
  );
};
