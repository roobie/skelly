// Where the items in a pile lie (`packages/deadvox/DESIGN.md`, "Piles and item models"). An item with a model lies
// at its place in the pile's grid, turned the way it is there; the rest make up the
// generic bundle. Pure, so the render only has to put models where this says.

import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { Pile } from './inventory.ts';
import { PILE_GRID } from './inventoryScale.ts';
import { defOf, footprint, itemSize, type Placed } from './items.ts';

interface PiledModel {
  placed: Placed;
  model: string;
  /** The middle of the item's cells on the floor, in metres. */
  at: Vec3;
  /** Radians about y: 0 lays the model's long side (its x) along the world's x, π/2 along z. */
  yaw: number;
}

export interface PileLayout {
  models: PiledModel[];
  /** Items without a model, or whose model isn't loaded. */
  bundle: Placed[];
  /** The height the bundle rests at, in metres. */
  bundleBase: number;
}

/** The bundle's width, as a fraction of its cell. */
export const PILE_BUNDLE_WIDTH = 0.7;
const PILE_BUNDLE_BASE_HEIGHT_METRES = 0.06;
const PILE_BUNDLE_MAX_HEIGHT_METRES = 0.18;

export const pileBundleHeight = (registry: Registry, bundle: readonly Placed[]): number => {
  const cells = bundle.reduce((sum, { item }) => {
    const [width, height] = itemSize(registry, item);
    return sum + width * height;
  }, 0);
  const capacity = PILE_GRID.w * PILE_GRID.h;
  return PILE_BUNDLE_BASE_HEIGHT_METRES + PILE_BUNDLE_MAX_HEIGHT_METRES * Math.min(1, cells / capacity);
};

/**
 * The height, in blocks, that what lies in a pile's cell rests at over the part of the cell from `low` to `high`, as
 * fractions of the cell along x and z: the cell's floor, raised by any slope filling the cell.
 */
export type PileFloor = (
  pos: Readonly<Vec3>,
  low: readonly [number, number],
  high: readonly [number, number],
) => number;

/** A floor that is the bottom of the pile's cell everywhere. */
export const FLAT_FLOOR: PileFloor = ([, y]) => y;

/** The height, in blocks, the bundle in the middle of a pile's cell rests at. */
export const pileBundleBase = (pos: Readonly<Vec3>, floor: PileFloor = FLAT_FLOOR): number =>
  floor(
    pos,
    [0.5 - PILE_BUNDLE_WIDTH / 2, 0.5 - PILE_BUNDLE_WIDTH / 2],
    [0.5 + PILE_BUNDLE_WIDTH / 2, 0.5 + PILE_BUNDLE_WIDTH / 2],
  );

export interface PileLayoutOptions {
  /** Whether a model can be drawn yet. */
  readonly hasModel?: ((id: string) => boolean) | undefined;
  readonly floor?: PileFloor | undefined;
}

/**
 * Lays out a pile on its block of floor. The grid's x runs along the world's x and its y along the world's z. Each
 * model, and the bundle, rests at the highest of the floor under it, so on a slope none sinks into it.
 */
export const pileLayout = (
  registry: Registry,
  pile: Pile,
  blockSize: number,
  { hasModel = () => true, floor = FLAT_FLOOR }: PileLayoutOptions = {},
): PileLayout => {
  const layout: PileLayout = { models: [], bundle: [], bundleBase: pileBundleBase(pile.pos, floor) * blockSize };
  const [bx, , bz] = pile.pos;
  for (const placed of pile.items) {
    const def = defOf(registry, placed.item.type);
    if (def.model === undefined || !hasModel(def.model)) {
      layout.bundle.push(placed);
      continue;
    }
    const [w, h] = footprint(registry, placed.item, placed.rotated!);
    // A model's ground form lies with its long side on x; the item's long side is its size's longer one.
    const [width, height] = itemSize(registry, placed.item);
    const alongX = width >= height !== placed.rotated;
    const low = [placed.x! / PILE_GRID.w, placed.y! / PILE_GRID.h] as const;
    const high = [(placed.x! + w) / PILE_GRID.w, (placed.y! + h) / PILE_GRID.h] as const;
    layout.models.push({
      placed,
      model: def.model,
      at: [
        (bx + (low[0] + high[0]) / 2) * blockSize,
        floor(pile.pos, low, high) * blockSize,
        (bz + (low[1] + high[1]) / 2) * blockSize,
      ],
      yaw: alongX ? 0 : Math.PI / 2,
    });
  }
  return layout;
};

export const pileItemPosition = (
  registry: Registry,
  pile: Pile,
  itemUid: number,
  { blockSize, ...options }: PileLayoutOptions & { blockSize: number },
): Vec3 | undefined => {
  const layout = pileLayout(registry, pile, blockSize, options);
  const model = layout.models.find(({ placed }) => placed.item.uid === itemUid);
  if (model) {
    return model.at;
  }
  return layout.bundle.some(({ item }) => item.uid === itemUid)
    ? pileBundlePosition(registry, pile, layout, blockSize)
    : undefined;
};

/** Where the bundle's middle lies, in metres. */
export const pileBundlePosition = (registry: Registry, pile: Pile, layout: PileLayout, blockSize: number): Vec3 => [
  (pile.pos[0] + 0.5) * blockSize,
  layout.bundleBase + pileBundleHeight(registry, layout.bundle) / 2,
  (pile.pos[2] + 0.5) * blockSize,
];
