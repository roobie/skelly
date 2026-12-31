// Which cells are one standing tree. The placement that stamped a tree is its identity: a scan of joined wood would
// take in walls, posts and the neighbour's crown.

import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import type { BlockBox } from './structure.ts';
import type { TreePlacement } from './vegetation.ts';

export type TreeRefusal = 'notTree' | 'unknownExtent' | 'tangled' | 'changed' | 'burning';

export interface StandingTree {
  /** Its origin is the foot of the trunk. */
  readonly tree: TreePlacement;
  /** Every cell the placement wrote, foliage included, once each. */
  readonly cells: readonly Vec3[];
}

const contains = ({ min, max }: BlockBox, cell: Readonly<Vec3>): boolean =>
  cell.every((value, axis) => value >= min[axis]! && value < max[axis]!);

const volume = ({ min, max }: BlockBox): number =>
  Math.max(0, max[0] - min[0]) * Math.max(0, max[1] - min[1]) * Math.max(0, max[2] - min[2]);

function* boxCells({ min, max }: BlockBox): Generator<Vec3> {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  for (let y = y0; y < y1; y++) {
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        yield [x, y, z];
      }
    }
  }
}

const clipped = (box: BlockBox, within: BlockBox): BlockBox => ({
  min: box.min.map((value, axis) => Math.max(value, within.min[axis]!)) as Vec3,
  max: box.max.map((value, axis) => Math.min(value, within.max[axis]!)) as Vec3,
  block: box.block,
});

const envelope = (boxes: readonly BlockBox[]): BlockBox => ({
  min: [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!))) as Vec3,
  max: [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!))) as Vec3,
  block: 0,
});

/** Every other placement that could share a cell with `tree`, from each column its footprint crosses. */
const neighbours = (terrain: CanonicalTerrain, tree: TreePlacement): Set<TreePlacement> => {
  const found = new Set<TreePlacement>();
  const { bounds } = tree;
  for (let cz = Math.floor(bounds.z0 / CHUNK); cz < Math.ceil(bounds.z1 / CHUNK); cz++) {
    for (let cx = Math.floor(bounds.x0 / CHUNK); cx < Math.ceil(bounds.x1 / CHUNK); cx++) {
      for (const other of terrain.terrain.treesInColumn(cx, cz)) {
        found.add(other);
      }
    }
  }
  found.delete(tree);
  return found;
};

/** Whether another tree writes one of `cells`, or that they can't all be read within `budget`. */
const overlap = (
  cells: ReadonlyMap<string, Vec3>,
  others: Iterable<TreePlacement>,
  whole: BlockBox,
  budget: number,
): TreeRefusal | undefined => {
  let left = budget;
  for (const other of others) {
    for (const box of other.boxes) {
      const near = clipped(box, whole);
      left -= volume(near);
      if (left < 0) {
        return 'unknownExtent';
      }
      for (const cell of boxCells(near)) {
        if (cells.has(cell.join(','))) {
          return 'tangled';
        }
      }
    }
  }
  return undefined;
};

/** The cells the placement's boxes fill, or why they can't be told apart from another tree's. */
const ownCells = (terrain: CanonicalTerrain, tree: TreePlacement, budget: number): Vec3[] | TreeRefusal => {
  const { minCy, maxCy } = terrain.terrain.scale;
  const whole = envelope(tree.boxes);
  // Past the world's height a tree is clipped, so the cells standing are not all of it.
  if (whole.min[1] < minCy * CHUNK || whole.max[1] > (maxCy + 1) * CHUNK) {
    return 'unknownExtent';
  }
  const spent = tree.boxes.reduce((sum, box) => sum + volume(box), 0);
  if (spent > budget) {
    return 'unknownExtent';
  }
  const cells = new Map<string, Vec3>();
  for (const box of tree.boxes) {
    for (const cell of boxCells(box)) {
      cells.set(cell.join(','), cell);
    }
  }
  return overlap(cells, neighbours(terrain, tree), whole, budget - spent) ?? [...cells.values()];
};

/**
 * Why the cells no longer are the tree that was planted. Every block change leaves a stamp, so a cell taken away stays
 * counted even when the same block is put back.
 */
const harm = ({ world }: CanonicalTerrain, cells: readonly Vec3[]): TreeRefusal | undefined => {
  for (const cell of cells) {
    if (world.fire.has(cell)) {
      return 'burning';
    }
    if (world.rubble.get(cell) !== undefined) {
      return 'changed';
    }
  }
  return undefined;
};

/**
 * The one intact standing tree whose trunk is at `aimed`, changing nothing. An unchanged cell of it holds what the tree
 * stamped, since only another tree could have stamped over it: buildings and yards are reserved against trees, rock
 * knobs that would meet one are dropped, and no site adds stamp stages after its trees.
 */
export const standingTree = (
  terrain: CanonicalTerrain,
  registry: Registry,
  aimed: Readonly<Vec3>,
): StandingTree | { readonly refusal: TreeRefusal } => {
  const tuning = claimed(registry.supportTuning, 'support');
  if (!tuning) {
    throw new Error('Naming a tree needs support tuning');
  }
  const isTrunk = (block: number): boolean => registry.blocks[block]?.tree === 'trunk';
  const tree = terrain.terrain.treesInColumn(toChunk(aimed[0]), toChunk(aimed[2])).find((candidate) => {
    const last = candidate.boxes.findLast((box) => contains(box, aimed));
    return last !== undefined && isTrunk(last.block);
  });
  if (!tree) {
    return { refusal: 'notTree' };
  }
  const cells = ownCells(terrain, tree, tuning.fellTreeCells);
  if (typeof cells === 'string') {
    return { refusal: cells };
  }
  const refusal = harm(terrain, cells);
  return refusal ? { refusal } : { tree, cells };
};
