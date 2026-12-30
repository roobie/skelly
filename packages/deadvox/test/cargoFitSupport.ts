// A cargo space the player fits themselves, since no vehicle that can be driven has one from content.

import { legalAddonPlacements } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import type { Inventory, Item } from '@skelly/engine/inventory';

const FITTING = 'fixture_cargo';

/** The cargo space item of `cells`, not yet fitted. */
const loose = (inventory: Inventory, cells: readonly [number, number, number]): Item => {
  const item = inventory.create('cargo_space', 1);
  item.cargo = [...cells];
  item.pockets = [[]];
  return item;
};

/** Whether build `id` has a load floor with room for a cargo space of `cells`. */
export const holdsCargo = (inventory: Inventory, id: number, cells: readonly [number, number, number]): boolean =>
  legalAddonPlacements(inventory.registry, loose(inventory, cells), inventory.vehicles.get(id)!).some(
    (floor) => floor.cells.length > 0,
  );

/** Fits a cargo space of `cells` onto the first load floor of build `id` that takes it, and returns its item. */
export const fitCargo = (inventory: Inventory, id: number, cells: readonly [number, number, number]): Item => {
  const item = loose(inventory, cells);
  const [placement] = legalAddonPlacements(inventory.registry, item, inventory.vehicles.get(id)!).flatMap(
    (floor) => floor.cells,
  );
  if (!(placement && inventory.add(item, { kind: 'hand', side: 'right' }))) {
    throw new Error('The build takes no such cargo space');
  }
  const refused = inventory.vehicleTransfer({
    kind: 'install',
    vehicleId: id,
    fittingId: FITTING,
    itemUid: item.uid,
    placement,
  });
  if (refused) {
    throw new Error(`The cargo space would not go on: ${refused}`);
  }
  return item;
};
