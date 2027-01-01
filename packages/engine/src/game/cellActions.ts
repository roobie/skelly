import { claimed } from '../core/capabilities.ts';
import { type CutWorld, cellCutPlan } from '../core/cellCutting.ts';
import type { Vec3 } from '../core/coords.ts';
import type { Inventory } from '../core/inventory.ts';
import { repairCeiling } from '../core/items.ts';
import { NOT_LOADED } from '../core/terrainRead.ts';
import type { ClockConversion } from '../core/time.ts';
import type { ItemAction } from './itemActions.ts';

export const cellActionsFor = (
  inventory: Inventory,
  world: CutWorld,
  cell: Vec3,
  { knownRecipes, clock }: { readonly knownRecipes: ReadonlySet<string>; readonly clock: ClockConversion },
): ItemAction[] => {
  const { registry } = inventory;
  const text = claimed(registry.ui, 'interface')!.screenText.worldService;
  if (inventory.rubble?.standing(cell)) {
    return [{ id: 'take_apart', label: text.takeApart }];
  }
  const actions: ItemAction[] = [];
  const state = inventory.cellRepair?.state(cell);
  if (
    state &&
    [...knownRecipes].some((id) => {
      const recipe = registry.recipes.get(id);
      return (
        recipe?.repair?.block === state.block && 1 - state.damage / state.durability < repairCeiling(registry, recipe)
      );
    })
  ) {
    actions.push({ id: 'repair', label: text.repair });
  }
  // Offered on what the trunk declares alone: whether this tree may come down costs too much to ask of a ring.
  const aimed = world.getBlock(...cell);
  // The eye reaches further up a trunk than the hands, and a review of a cell out of reach closes at once.
  if (aimed !== NOT_LOADED && registry.blocks[aimed]?.fell && inventory.canReachCell(cell)) {
    actions.push({ id: 'fell', label: text.fell });
  }
  // A placed or changed deposit is still offered, so choosing it says why it can't be dug.
  if (aimed !== NOT_LOADED && registry.blocks[aimed]?.dig && inventory.canReachCell(cell)) {
    actions.push({ id: 'dig', label: text.dig });
  }
  // A dry cutter still offers the cut, so choosing it says why it can't start.
  const cut = cellCutPlan(inventory, world, cell, { clock });
  if (cut.ok || cut.dry) {
    actions.push({ id: 'cut', label: text.cut });
  }
  return actions;
};
