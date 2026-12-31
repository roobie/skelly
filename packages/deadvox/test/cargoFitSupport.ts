// A cargo space the player fits themselves, on a build that has floor left for one.

import { cargoCorner, cargoFootprint, sizeCargo } from '@skelly/engine/internal/core/cargoSpace.ts';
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

/** `at`, a place on load floor `support`, with the size a fit of a cargo space of `cells` takes there. */
export const sizedPlacement = (
  inventory: Inventory,
  id: number,
  { support, at }: { readonly support: string; readonly at: readonly [number, number, number] },
  cells: readonly [number, number, number],
) => {
  const floor = inventory.cargoFloorOf(id, support, 'cargo_space')!;
  const corner = cargoCorner(floor, at, cells);
  return sizeCargo(floor, corner, corner, cargoFootprint(floor, cells)).placement!;
};

/**
 * Fits a cargo space of the footprint of `cells` onto a load floor of build `id` that takes it, and returns its item.
 * It goes in the first legal place along the floors, or with `last` the last, so two spaces can stand apart on one
 * floor. It takes all the height there, as every fit does.
 */
export const fitCargo = (
  inventory: Inventory,
  id: number,
  cells: readonly [number, number, number],
  { fittingId = FITTING, last = false }: { readonly fittingId?: string; readonly last?: boolean } = {},
): Item => {
  const item = loose(inventory, cells);
  const placements = legalAddonPlacements(inventory.registry, item, inventory.vehicles.get(id)!).flatMap(
    ({ support, cells: spots }) => spots.map((spot) => ({ support, spot })),
  );
  const chosen = placements.at(last ? -1 : 0);
  if (!(chosen && inventory.add(item, { kind: 'hand', side: 'right' }))) {
    throw new Error('The build takes no such cargo space');
  }
  const refused = inventory.vehicleTransfer({
    kind: 'install',
    vehicleId: id,
    fittingId,
    itemUid: item.uid,
    placement: sizedPlacement(inventory, id, { support: chosen.support, at: chosen.spot.at }, cells),
  });
  if (refused) {
    throw new Error(`The cargo space would not go on: ${refused}`);
  }
  return item;
};
