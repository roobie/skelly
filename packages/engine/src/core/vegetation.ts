// Seed-owned vegetation placements; every chunk stamps the same clipped boxes independently.
import type { Chunk } from './chunk.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { Rng, valueNoise2 } from './random.ts';
import type { Scale } from './scale.ts';
import type { TreeConeCrown } from './schema.ts';
import { type Rect, rectDistance, rectsOverlap } from './site.ts';
import { siteGenerationOf, sitePalette } from './sitePalette.ts';
import { type BlockBox, type MetreBox, rasterize, stampChunk } from './structure.ts';
import type { TreeShape } from './treeShapes.ts';

/** Smooth seeded value noise with broad plateaus; the field's tuning is site-generation content. Coordinates are metres. */
export const forestDensityAt = (
  registry: Pick<Registry, 'siteGeneration'>,
  seed: number,
  x: number,
  z: number,
): number => densityFieldAt(siteGenerationOf(registry).vegetation.forestDensityField, seed, x, z);

export const densityFieldAt = (
  field: ReturnType<typeof siteGenerationOf>['vegetation']['forestDensityField'],
  seed: number,
  x: number,
  z: number,
): number =>
  fieldValue(field, valueNoise2(seed + field.seedSalt, x / field.wavelengthMetres, z / field.wavelengthMetres));

const fieldValue = (
  { floor, gain, ceiling }: ReturnType<typeof siteGenerationOf>['vegetation']['forestDensityField'],
  noise: number,
): number => Math.min(ceiling, floor + gain * noise);

/** Whether any seed could give the field a positive density anywhere: noise never passes 1. */
export const densityFieldCanBePositive = (
  field: ReturnType<typeof siteGenerationOf>['vegetation']['forestDensityField'],
): boolean => fieldValue(field, 1) > 0;

/** One placed prototype, whatever scatters it: trees, rock knobs. */
export interface Placed<Shape extends string> {
  readonly shape: Shape;
  readonly origin: Vec3;
  readonly bounds: Rect;
  readonly boxes: readonly BlockBox[];
}

export type TreePlacement = Placed<TreeShape>;

const crown = (leaf: number, centreY: number, [rx, ry, rz]: Vec3): MetreBox[] => {
  const boxes: MetreBox[] = [];
  for (let y = centreY - ry; y < centreY + ry; y += 0.5) {
    for (let z = -rz; z < rz; z += 0.5) {
      const remaining = 1 - ((y + 0.25 - centreY) / ry) ** 2 - ((z + 0.25) / rz) ** 2;
      if (remaining > 0) {
        const width = rx * Math.sqrt(remaining);
        boxes.push({ min: [-width, y, z], max: [width, y + 0.5, z + 0.5], block: leaf });
      }
    }
  }
  return boxes;
};

const cone = (leaf: number, { baseMetres, topMetres, taper, minHalfWidthMetres }: TreeConeCrown): MetreBox[] => {
  const boxes: MetreBox[] = [];
  for (let y = baseMetres; y < topMetres; y += 0.5) {
    const width = Math.max(minHalfWidthMetres, (topMetres - y) * taper);
    boxes.push({ min: [-width, y, -width], max: [width, y + 0.5, width], block: leaf });
  }
  return boxes;
};

/** Metre-authored shapes reuse structure rasterization and chunk clipping, not another stamping engine. */
export const treeShapes = (registry: Registry, scale: Scale): Readonly<Record<TreeShape, readonly BlockBox[]>> => {
  const { trunk, branch, leaves: leaf } = sitePalette(registry).trees;
  const { trunkHalfWidthMetres: half, branchLayer, shapes } = siteGenerationOf(registry).vegetation.trees;
  const upper = branchLayer.topDropMetres;
  const lower = upper + branchLayer.thicknessMetres;
  const lowest = lower + branchLayer.thicknessMetres;
  const wood = (height: number, reach: number): MetreBox[] => [
    { min: [-reach, height - lower, -half], max: [reach, height - upper, half], block: branch },
    { min: [-half, height - lowest, -reach], max: [half, height - lower, reach], block: branch },
    { min: [-half, 0, -half], max: [half, height, half], block: trunk },
  ];
  const authored = (shape: TreeShape): MetreBox[] => {
    const { crown: leaves, heightMetres, branchReachMetres } = shapes[shape];
    const crownBoxes =
      leaves.kind === 'cone' ? cone(leaf, leaves) : crown(leaf, leaves.centreMetres, leaves.radiiMetres);
    return [...crownBoxes, ...wood(heightMetres, branchReachMetres)];
  };
  // Anchor on the centre of a ground block, so a 0.5m trunk occupies one 0.5m cell.
  const compile = (boxes: MetreBox[]) =>
    rasterize(
      boxes.map((box) => ({
        ...box,
        min: [box.min[0] + scale.blockSize / 2, box.min[1], box.min[2] + scale.blockSize / 2] as Vec3,
        max: [box.max[0] + scale.blockSize / 2, box.max[1], box.max[2] + scale.blockSize / 2] as Vec3,
      })),
      scale.blockSize,
    );
  return {
    broadleaf: compile(authored('broadleaf')),
    conifer: compile(authored('conifer')),
    young: compile(authored('young')),
  };
};

export const placeTree = <Shape extends string>(
  shape: Shape,
  origin: Vec3,
  prototype: readonly BlockBox[],
): Placed<Shape> => {
  const boxes = prototype.map((box) => ({
    ...box,
    min: box.min.map((value, axis) => value + origin[axis]!) as Vec3,
    max: box.max.map((value, axis) => value + origin[axis]!) as Vec3,
  }));
  return {
    shape,
    origin,
    boxes,
    bounds: {
      x0: Math.min(...boxes.map((box) => box.min[0])),
      x1: Math.max(...boxes.map((box) => box.max[0])),
      z0: Math.min(...boxes.map((box) => box.min[2])),
      z1: Math.max(...boxes.map((box) => box.max[2])),
    },
  };
};

/**
 * The cells a scatter walks over an area in blocks, one every `step` blocks. It stands at most one prototype in each
 * whatever the shape, so `count` bounds the placements an area can ever hold.
 */
export const scatterGrid = (area: Rect, step: number): Rect & { readonly count: number } => {
  const x0 = Math.floor(area.x0 / step);
  const x1 = Math.ceil(area.x1 / step);
  const z0 = Math.floor(area.z0 / step);
  const z1 = Math.ceil(area.z1 / step);
  return { x0, x1, z0, z1, count: (x1 - x0) * (z1 - z0) };
};

/**
 * Walks a grid of cells and stands at most one prototype in each, off the cell's centre by a seeded jitter, where its
 * chance holds and its whole footprint lies inside the area and clear of every reserved rectangle. Cells are seeded by
 * `stream` and their coordinates, so each placement is the same whatever else is placed.
 */
export const scatterPlacements = <Shape extends string>({
  seed,
  stream,
  area,
  cellMetres,
  jitterMetres,
  blockSize,
  chance,
  shapeMix,
  prototypes,
  ground,
  reserved,
}: {
  seed: number;
  stream: string;
  area: Rect;
  cellMetres: number;
  jitterMetres: number;
  blockSize: number;
  chance: number | ((x: number, z: number) => number);
  shapeMix: (x: number, z: number) => readonly Shape[];
  prototypes: Readonly<Record<Shape, readonly BlockBox[]>>;
  ground: (x: number, z: number) => number;
  reserved: readonly Rect[];
}): Placed<Shape>[] => {
  const step = cellMetres / blockSize;
  const jitter = Math.round(jitterMetres / blockSize);
  const placed: Placed<Shape>[] = [];
  const grid = scatterGrid(area, step);
  for (let cz = grid.z0; cz < grid.z1; cz++) {
    for (let cx = grid.x0; cx < grid.x1; cx++) {
      const rng = Rng.stream(seed, `${stream}:${cx},${cz}`);
      const occupancy = typeof chance === 'number' ? chance : chance((cx + 0.5) * cellMetres, (cz + 0.5) * cellMetres);
      if (!rng.chance(occupancy)) {
        continue;
      }
      const x = Math.floor((cx + 0.5) * step) + rng.int(-jitter, jitter);
      const z = Math.floor((cz + 0.5) * step) + rng.int(-jitter, jitter);
      const mix = shapeMix((cx + 0.5) * cellMetres, (cz + 0.5) * cellMetres);
      const shape = mix[rng.int(0, mix.length - 1)]!;
      const item = placeTree(shape, [x, ground(x, z) + 1, z], prototypes[shape]);
      if (
        item.bounds.x0 >= area.x0 &&
        item.bounds.x1 <= area.x1 &&
        item.bounds.z0 >= area.z0 &&
        item.bounds.z1 <= area.z1 &&
        !reserved.some((rect) => rectsOverlap(rect, item.bounds))
      ) {
        placed.push(item);
      }
    }
  }
  return placed;
};

export const vegetationPlacements = ({
  seed,
  registry,
  scale,
  area,
  density,
  ground,
  reserved,
  shapeMix,
}: {
  seed: number;
  registry: Registry;
  scale: Scale;
  area: Rect;
  density: number | ((x: number, z: number) => number);
  ground: (x: number, z: number) => number;
  reserved: readonly Rect[];
  shapeMix: (x: number, z: number) => readonly TreeShape[];
}): TreePlacement[] => {
  const { treeCellMetres, treeJitterMetres } = siteGenerationOf(registry).vegetation;
  return scatterPlacements({
    seed,
    stream: 'vegetation',
    area,
    cellMetres: treeCellMetres,
    jitterMetres: treeJitterMetres,
    blockSize: scale.blockSize,
    chance: density,
    shapeMix,
    prototypes: treeShapes(registry, scale),
    ground,
    reserved,
  });
};

/** Rock knobs: the same scatter as trees, drawn from the site generation's block-authored shapes in the palette's rock. */
export const knobPlacements = ({
  seed,
  registry,
  scale,
  area,
  chance,
  shapeMix,
  ground,
  reserved,
}: {
  seed: number;
  registry: Registry;
  scale: Scale;
  area: Rect;
  chance: (x: number, z: number) => number;
  shapeMix: (x: number, z: number) => readonly string[];
  ground: (x: number, z: number) => number;
  reserved: readonly Rect[];
}): Placed<string>[] => {
  const { knobs } = siteGenerationOf(registry).vegetation;
  if (!knobs) {
    return [];
  }
  const { rock } = sitePalette(registry).terrain;
  const prototypes = Object.fromEntries(
    Object.entries(knobs.shapes).map(([id, { boxes }]) => [
      id,
      boxes.map(({ min, max }) => ({ min, max, block: rock })),
    ]),
  );
  return scatterPlacements({
    seed,
    stream: 'knob',
    area,
    cellMetres: knobs.cellMetres,
    jitterMetres: knobs.jitterMetres,
    blockSize: scale.blockSize,
    chance,
    shapeMix,
    prototypes,
    ground,
    reserved,
  });
};

const EMPTY_TREES: readonly never[] = [];

/** Seed-owned footprint buckets, built once. Query cost depends on nearby placements, not site extent. */
export class TreeIndex<Item extends Placed<string> = TreePlacement> {
  readonly trees: readonly Item[];
  private readonly columns = new Map<string, Item[]>();

  constructor(trees: readonly Item[]) {
    this.trees = trees;
    for (const tree of trees) {
      // Bounds are exclusive block rectangles, shared by litter and clipped voxel writes.
      for (let cz = Math.floor(tree.bounds.z0 / CHUNK); cz < Math.ceil(tree.bounds.z1 / CHUNK); cz++) {
        for (let cx = Math.floor(tree.bounds.x0 / CHUNK); cx < Math.ceil(tree.bounds.x1 / CHUNK); cx++) {
          const key = `${cx},${cz}`;
          const bucket = this.columns.get(key) ?? [];
          bucket.push(tree);
          this.columns.set(key, bucket);
        }
      }
    }
  }

  inColumn(cx: number, cz: number): readonly Item[] {
    return this.columns.get(`${cx},${cz}`) ?? EMPTY_TREES;
  }

  at(x: number, z: number): readonly Item[] {
    return this.inColumn(Math.floor(x / CHUNK), Math.floor(z / CHUNK));
  }
}

export const stampTrees = (chunk: Chunk, trees: readonly Placed<string>[]): void => {
  const column = { x0: chunk.cx * CHUNK, x1: (chunk.cx + 1) * CHUNK, z0: chunk.cz * CHUNK, z1: (chunk.cz + 1) * CHUNK };
  for (const tree of trees) {
    if (rectsOverlap(column, tree.bounds)) {
      stampChunk(chunk, tree.boxes);
    }
  }
};

/** Litter follows the seed-owned tree footprint; surface generation does not depend on loaded neighbours. */
export const leafLitterAt = (trees: readonly TreePlacement[], x: number, z: number): boolean =>
  trees.some((tree) => tree.shape !== 'conifer' && rectDistance(tree.bounds, x, z) === 0);
