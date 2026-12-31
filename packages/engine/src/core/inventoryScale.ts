// Inventory space at real size (`packages/deadvox/DESIGN.md`, "The item model"): content names the side of one cell, and every
// footprint and pocket is a real size rounded up to it. These checks hold content to that unit.

import type { FurnitureDef, ItemDef, ModelDef, Registry } from './content.ts';
import { spawnHolder } from './holders.ts';
import { type GridSize, sizeFits } from './items.ts';
import { BLOCK_SIZE } from './scale.ts';

/** What one block of floor holds. A long item lies past the block's edge, so the pile is longer than the block. */
export const PILE_GRID: GridSize = { w: 12, h: 6 };

// Rounding metres up to cells must not turn a float's last bit into a whole extra cell.
const cellsFor = (metres: number, cellMetres: number): number => Math.ceil(metres / cellMetres - 1e-9);

/** How far the model's grip and anchors reach along its long x axis: a floor for the real length. */
const anchorSpanMetres = (model: ModelDef): number | undefined => {
  const xs = [...Object.values(model.anchors ?? {}), ...(model.grip ? [model.grip.at] : [])].map(([x]) => x);
  return xs.length < 2 ? undefined : Math.max(...xs) - Math.min(...xs);
};

/** An item's long side must cover what its model's anchors already span. */
export const footprintScaleIssue = (registry: Registry, item: ItemDef, cellMetres: number): string | undefined => {
  const model = item.model === undefined ? undefined : registry.models.get(item.model);
  const span = model && anchorSpanMetres(model);
  if (span === undefined) {
    return undefined;
  }
  const needed = cellsFor(span, cellMetres);
  return Math.max(...item.size) >= needed
    ? undefined
    : `model "${item.model}" spans ${needed} cells between its anchors, longer than the footprint`;
};

/** A pocket can't be larger than the furniture's two largest sides, in cells. */
export const pocketScaleIssue = (
  furniture: FurnitureDef,
  grid: readonly [number, number],
  cellMetres: number,
): string | undefined => {
  const [long, short] = [...furniture.size]
    .sort((a, b) => b - a)
    .map((blocks) => cellsFor(blocks * BLOCK_SIZE, cellMetres));
  return sizeFits(grid, { w: long!, h: short! }) ? undefined : 'pocket is larger than the furniture it is inside';
};

/** Rigid storage cannot create space by being packed inside another container; a holder holds only contents. */
export const rigidPocketScaleIssue = (item: ItemDef): string | undefined => {
  if (!item.container?.rigid || item.container.holds) {
    return undefined;
  }
  const { pockets } = item.container;
  const [w, h] = item.size;
  return pockets.every(({ grid }) => grid && sizeFits(grid, { w, h })) &&
    pockets.reduce((area, { grid }) => area + (grid ? grid[0] * grid[1] : 0), 0) <= w * h
    ? undefined
    : 'rigid container pockets exceed its footprint';
};

const tableItems = (registry: Registry, table: string, seen = new Set<string>()): Set<string> => {
  const items = new Set<string>();
  if (seen.has(table)) {
    return items;
  }
  seen.add(table);
  for (const entry of registry.loot.get(table)?.entries ?? []) {
    if (entry.item !== undefined) {
      items.add(spawnHolder(registry, entry.item, entry.loose) ?? entry.item);
    } else if (entry.table !== undefined) {
      for (const item of tableItems(registry, entry.table, seen)) {
        items.add(item);
      }
    }
  }
  return items;
};

// Furnishing leaves out a rolled item that fits no pocket, so an oversized table entry would never appear.
export const rolledFitIssue = (registry: Registry, furniture: FurnitureDef, table: string): string | undefined => {
  const pockets = furniture.container?.pockets ?? [];
  const misfit = [...tableItems(registry, table)].find((id) => {
    const item = registry.items.get(id);
    return (
      item &&
      ((furniture.container?.accepts !== undefined && !furniture.container.accepts.includes(id)) ||
        !pockets.some(({ grid }) => !grid || sizeFits(item.size, { w: grid[0], h: grid[1] })))
    );
  });
  return misfit === undefined
    ? undefined
    : `loot table "${table}" rolls "${misfit}", which fits no pocket of "${furniture.id}"`;
};

/** Dropping puts an item in a floor pile, so every item has to fit one. */
export const pileFitIssue = (item: ItemDef, pile: GridSize): string | undefined =>
  [item.size, item.vehicle?.cargoSpace?.loadedSize].every((size) => !size || sizeFits(size, pile))
    ? undefined
    : 'footprint is larger than a floor pile';
