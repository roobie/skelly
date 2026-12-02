/**
 * Ranks the chunk columns around the view's column; the view generates and meshes lower ranks first. An order never
 * changes which columns the view streams, so handing over a new one re-meshes nothing.
 */
export interface ViewOrder {
  /** The rank of the column `dx, dz` columns from the view's column. */
  readonly rank: (dx: number, dz: number) => number;
}

/** The view's default order, nearest first, so the view's own surroundings come first. */
export const nearestFirst: ViewOrder = { rank: (dx, dz) => dx * dx + dz * dz };

/** `offsets` in `order`, columns of equal rank in the order they came. */
export const orderedOffsets = (offsets: readonly (readonly [number, number])[], order: ViewOrder): [number, number][] =>
  offsets
    .map(([dx, dz]): [number, number] => [dx, dz])
    .sort(([ax, az], [bx, bz]) => order.rank(ax, az) - order.rank(bx, bz));
