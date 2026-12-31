import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { standingTree } from '@skelly/engine/internal/core/treeHarvest.ts';
import { placeTree, type TreePlacement } from '@skelly/engine/internal/core/vegetation.ts';
import type { BlockBox } from '@skelly/engine/world';
import {
  CHUNK,
  Forest,
  makeScale,
  sitePalette,
  type TerrainEvaluator,
  toChunk,
  type Vec3,
  World,
} from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureTerrain, terrainFor } from './fixtures/terrain.ts';

const registry = baseRegistry();
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const floor = 3;
const { trees: palette, terrain: ground } = sitePalette(registry);

/** A small tree: a crown two cells out from the trunk, a branch in it and a trunk through it. */
const prototype: BlockBox[] = [
  { min: [-2, 3, -2], max: [3, 5, 3], block: palette.leaves },
  { min: [-1, 2, 0], max: [2, 3, 1], block: palette.branch },
  { min: [0, 0, 0], max: [1, 4, 1], block: palette.trunk },
];
const volume = (boxes: readonly BlockBox[]) =>
  boxes.reduce((sum, { min, max }) => sum + (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]), 0);
const treeAt = (x: number, z = 8): TreePlacement => placeTree('young', [x, floor + 1, z], prototype);

const terrainWith = (trees: readonly TreePlacement[]) =>
  fixtureTerrain({
    scale,
    blocks: ground,
    site: {
      kind: 'forest-flat',
      data: { floor, bounds: { x0: -CHUNK, x1: 4 * CHUNK, z0: -CHUNK, z1: CHUNK }, trees, litter: ground.grass },
    },
  });
const planted = (trees: readonly TreePlacement[]) => {
  const world = new World();
  return { world, canonical: new CanonicalTerrain(world, terrainWith(trees)) };
};
const trunkOf = ({ origin }: TreePlacement): Vec3 => [...origin];
const withBudget = (fellTreeCells: number) => {
  const limited = baseRegistry();
  const tuning = claimed(limited.supportTuning, 'support')!;
  limited.supportTuning.set(tuning.id, { ...tuning, fellTreeCells });
  return limited;
};

/** The cells a generated column holds tree blocks at. */
const stampedCells = (terrain: TerrainEvaluator, columns: readonly number[]) => {
  const cells: string[] = [];
  const wood: ReadonlySet<number> = new Set([palette.trunk, palette.branch, palette.leaves]);
  for (const cx of columns) {
    const [chunk] = terrain.generateColumn(cx, 0);
    for (let y = 0; y < CHUNK; y++) {
      for (let z = 0; z < CHUNK; z++) {
        for (let x = 0; x < CHUNK; x++) {
          if (wood.has(chunk!.get(x, y, z))) {
            cells.push([cx * CHUNK + x, y, z].join(','));
          }
        }
      }
    }
  }
  return cells.sort(compareCodeUnits);
};

describe('naming one standing tree', () => {
  it('names every cell the placement wrote once, foliage and cells across a column edge included', () => {
    const tree = treeAt(CHUNK - 1);
    const { canonical } = planted([tree]);
    const found = standingTree(canonical, registry, trunkOf(tree));
    expect('cells' in found && found.cells.map((cell) => cell.join(',')).sort(compareCodeUnits)).toEqual(
      stampedCells(canonical.terrain, [0, 1]),
    );
  });

  it('names no tree for foliage, or for tree wood that no placement wrote', () => {
    const tree = treeAt(8);
    const { world, canonical } = planted([tree]);
    canonical.ensureColumn(0, 0);
    const post: Vec3 = [20, floor + 1, 8];
    world.setBlock(...post, palette.trunk);
    expect(standingTree(canonical, registry, post)).toEqual({ refusal: 'notTree' });
    expect(standingTree(canonical, registry, [6, floor + 4, 6])).toEqual({ refusal: 'notTree' });
  });

  it.each([
    ['cold', false],
    ['resident', true],
  ])('refuses both trees whose crowns share a cell across a column edge, in %s columns', (_, resident) => {
    // The crowns reach two cells each way, so trunks four apart share their facing layer.
    const trees = [treeAt(CHUNK - 3), treeAt(CHUNK + 1)];
    const { world, canonical } = planted(trees);
    if (resident) {
      installColumn(world, canonical.terrain.generateColumn(0, 0));
      installColumn(world, canonical.terrain.generateColumn(1, 0));
    }
    for (const tree of trees) {
      expect(standingTree(canonical, registry, trunkOf(tree))).toEqual({ refusal: 'tangled' });
    }
  });

  it('names each of two trees whose crowns only touch', () => {
    const trees = [treeAt(CHUNK - 3), treeAt(CHUNK + 2)];
    const { canonical } = planted(trees);
    for (const tree of trees) {
      expect(standingTree(canonical, registry, trunkOf(tree))).toHaveProperty('tree', tree);
    }
  });

  it('refuses a tree with a leaf taken away and put back', () => {
    const tree = treeAt(8);
    const { world, canonical } = planted([tree]);
    const leaf: Vec3 = [6, floor + 4, 6];
    canonical.ensureCell(...leaf);
    world.setBlock(...leaf, 0);
    world.setBlock(...leaf, palette.leaves);
    expect(standingTree(canonical, registry, trunkOf(tree))).toEqual({ refusal: 'changed' });
  });

  it('refuses a burning tree', () => {
    const tree = treeAt(8);
    const { world, canonical } = planted([tree]);
    expect(world.fire.ignite(canonical, registry, trunkOf(tree), Number.MAX_SAFE_INTEGER)).toBe(true);
    expect(standingTree(canonical, registry, trunkOf(tree))).toEqual({ refusal: 'burning' });
  });

  it("charges the tree's boxes and the neighbours' probes to the cell budget", () => {
    const trees = [treeAt(8), treeAt(13)];
    const alone = planted([trees[0]!]).canonical;
    const own = volume(prototype);
    expect(standingTree(alone, withBudget(own), trunkOf(trees[0]!))).toHaveProperty('tree');
    expect(standingTree(alone, withBudget(own - 1), trunkOf(trees[0]!))).toEqual({ refusal: 'unknownExtent' });
    const pair = planted(trees).canonical;
    expect(standingTree(pair, withBudget(2 * own), trunkOf(trees[0]!))).toHaveProperty('tree');
    // A stump under the crown shares no cell, but reading it to know that costs one.
    const stump = placeTree('young', [6, floor + 1, 6], [{ min: [0, 0, 0], max: [1, 1, 1], block: palette.trunk }]);
    const crowded = planted([trees[0]!, stump]).canonical;
    expect(standingTree(crowded, withBudget(own + 1), trunkOf(trees[0]!))).toHaveProperty('tree');
    expect(standingTree(crowded, withBudget(own), trunkOf(trees[0]!))).toEqual({ refusal: 'unknownExtent' });
  });

  it('refuses a tree the world height clips', () => {
    const tree = placeTree('young', [8, CHUNK - 3, 8], prototype);
    expect(standingTree(planted([tree]).canonical, registry, trunkOf(tree))).toEqual({ refusal: 'unknownExtent' });
  });

  it.each(['young', 'broadleaf', 'conifer'])("names a generated forest's %s within the content budget", (shape) => {
    const world = new World();
    const forest = new Forest(1, registry, makeScale(0.5), 0.25);
    const canonical = new CanonicalTerrain(world, terrainFor(forest, registry, makeScale(0.5), 1));
    const found = forest.trees
      .filter((tree) => tree.shape === shape)
      .slice(0, 8)
      .map((tree) => standingTree(canonical, registry, trunkOf(tree)));
    expect(found.some((result) => 'tree' in result)).toBe(true);
    expect(found).not.toContainEqual({ refusal: 'unknownExtent' });
  });

  it('names a tree an authored site planted', () => {
    const layout = registry.layouts.get('hunting_cabins')!;
    const { bounds } = layout;
    const site = new AuthoredSite(73, registry, makeScale(0.5), {
      ...layout,
      id: 'felling-woodland-fixture',
      buildings: [],
      tracks: [],
      actors: [],
      woodlands: [
        {
          polygon: [
            [bounds.x0, bounds.z0],
            [bounds.x1, bounds.z0],
            [bounds.x1, bounds.z1],
            [bounds.x0, bounds.z1],
          ],
          profile: 'woodland',
        },
      ],
    });
    const terrain = terrainFor(site, registry, makeScale(0.5), 73);
    const canonical = new CanonicalTerrain(new World(), terrain);
    const found = site.trees.slice(0, 8).map((tree) => standingTree(canonical, registry, trunkOf(tree)));
    const named = found.find((result) => 'tree' in result);
    expect(named && 'tree' in named && site.trees.includes(named.tree)).toBe(true);
    expect(terrain.treesInColumn(toChunk(site.trees[0]!.origin[0]), toChunk(site.trees[0]!.origin[2]))).toContain(
      site.trees[0],
    );
  });
});
