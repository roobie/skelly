// Served to the page by the vehicle locker flow, which asks the engine for a fitted cargo space's own grid.

import { type Inventory, itemContainer } from '@skelly/engine/inventory';

/** The cargo space fitted to build `vehicleId`, and the grid its own instance gives it. */
export const fittedSpace = (inventory: Inventory, vehicleId: number) => {
  const item = inventory.vehicles.get(vehicleId)?.fittings.find((fitting) => fitting.item.cargo)?.item;
  return item && { uid: item.uid, grid: itemContainer(inventory.registry, item)?.pockets[0]?.grid };
};
