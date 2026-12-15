import { ColumnIndex, ownerColumn } from './columnIndex.ts';
import type { Registry } from './content.ts';
import type { LootSpawnPoint } from './loot.ts';
import {
  type FurnitureSpawn,
  furnitureSpawns,
  type PlacedFurniture,
  placedFurniture,
  type Rect,
  SupplyFootprints,
} from './site.ts';
import type { Placement } from './templates.ts';

/**
 * One site's placement furniture, filed under the column its origin lies in, and its supply footprints, filed under
 * every column they reach; built once per site, so a column's arrival does not walk the whole site.
 */
export class PlacementColumns {
  private readonly furniture: ColumnIndex<PlacedFurniture>;
  private readonly footprints: SupplyFootprints;

  constructor(placements: readonly Placement[], points: Iterable<LootSpawnPoint>) {
    const placed = placements.flatMap(placedFurniture);
    this.furniture = new ColumnIndex(placed, ({ piece }) => ownerColumn(piece.pos));
    this.footprints = new SupplyFootprints(
      placed.map(({ piece }) => piece),
      points,
    );
  }

  /** The furniture anchored in the column, placement by placement and piece by piece, with its loot. */
  furnitureIn(
    site: { seed: number; registry: Registry },
    [cx, cz]: readonly [number, number],
    points: readonly LootSpawnPoint[],
  ): FurnitureSpawn[] {
    return furnitureSpawns(site, this.furniture.in(cx, cz), points);
  }

  supplySourcesIn(area: Rect): readonly (readonly [number, number])[] {
    return this.footprints.in(area);
  }
}
