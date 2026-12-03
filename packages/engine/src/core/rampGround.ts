import { CHUNK, chunkNumber, toChunk, toLocal, type Vec3 } from './coords.ts';
import type { PileFloor } from './pileLayout.ts';
import {
  highestRiseOver,
  playerWork,
  type RampCell,
  type RampField,
  type RampRead,
  rampCellAt,
  rampField,
  rampRayShape,
  slopeRiseAt,
} from './rampSurface.ts';
import type { RayAt, RayShape } from './raycast.ts';
import type { ChunkRead, ChunkSource } from './terrainRead.ts';
import type { World } from './world.ts';

/** The slope filling the open cell (`x`, `y`, `z`) over the ground block beneath it, if one lies there. */
export type SlopeAt = (x: number, y: number, z: number) => RampCell | undefined;

/** What the ground reads of a world: its chunks, the player's work that keeps edges hard, and whether it has slopes. */
export type RampWorld = ChunkSource & Pick<World, 'support' | 'dug' | 'ramps'>;

/** Block id 0 is air in every registry. */
const AIR = 0;
const NO_GROUND: RampField = {
  box: { min: [0, 0, 0], max: [0, 0, 0] },
  cells: new Map(),
  levels: 0,
  rows: { low: 0, high: -1 },
};

/** Chunk rows a field of ground in one chunk reads: its own and the one above, since a ramp reads two blocks up. */
const ROWS_READ = 2;

/**
 * The one ramp surface every ground query meets: feet, items, shots, sight and picking. One field per chunk of ground,
 * built when a query first reaches it and dropped when a chunk it reads, or a player-work mark in one, changes, since a
 * slope reads columns as far as `MESH_REACH` around it, within a chunk's neighbours. Player work keeps hard edges; see
 * `playerWork`. While the world's `ramps` switch is off there are no slopes, so the ground is its blocks.
 */
export class RampGround {
  private readonly fields = new Map<number, RampField>();
  private readonly shapes = new WeakMap<RampCell, RayShape>();
  private readonly world: RampWorld;
  private readonly blocks: RampRead['blocks'];
  /** Chunks of ground a pile's floor was read from since their field was last dropped. */
  private readonly floorChunks = new Set<number>();
  private floorChanges = 0;
  /** The field last asked of, which the next query most likely falls in. */
  private last: RampField = NO_GROUND;
  private readonly unwatch: (() => unknown)[];

  constructor(world: RampWorld, blocks: RampRead['blocks']) {
    this.world = world;
    this.blocks = blocks;
    const dropAround = (cx: number, cy: number, cz: number) => {
      this.last = NO_GROUND;
      for (let dy = 0; dy < ROWS_READ; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            this.drop(chunkNumber(cx + dx, cy - dy, cz + dz));
          }
        }
      }
    };
    const dropAroundCell = ([x, y, z]: Readonly<Vec3>) => dropAround(toChunk(x), toChunk(y), toChunk(z));
    // While the switch is off no field is built or read, so nothing is kept that a change would have to drop.
    const flip = () => {
      this.floorChanges += 1;
      this.fields.clear();
      this.floorChunks.clear();
      this.last = NO_GROUND;
    };
    this.unwatch = [
      world.watchChunks(dropAround),
      world.dug.watchMarks(dropAroundCell),
      world.support.watchPlaced(dropAroundCell),
      world.ramps.watch(flip),
    ];
  }

  /** Stops following the world's changes, for a ground that is done with. */
  dispose(): void {
    for (const unwatch of this.unwatch.splice(0)) {
      unwatch();
    }
  }

  private drop(key: number): void {
    this.fields.delete(key);
    if (this.floorChunks.delete(key)) {
      this.floorChanges += 1;
    }
  }

  readonly slopeAt: SlopeAt = (x, y, z) => {
    if (!this.world.ramps.on) {
      return;
    }
    // A body or ray asks of the cells around it in turn, nearly always within the chunk it last asked of.
    const { last } = this;
    const { min, max } = last.box;
    const inLast = x >= min[0] && x < max[0] && y > min[1] && y <= max[1] && z >= min[2] && z < max[2];
    const field = inLast ? last : this.fieldOf(toChunk(x), toChunk(y - 1), toChunk(z));
    if (field && field !== last) {
      this.last = field;
    }
    return field && rampCellAt(field, x, y - 1, z);
  };

  /** A pile's floor: the slope filling its cell holds what lies there up, so it is drawn and picked over the slope. */
  readonly pileFloor: PileFloor = (pos, low, high) => {
    const [x, y, z] = pos;
    if (!this.world.ramps.on) {
      return y;
    }
    this.floorChunks.add(chunkNumber(toChunk(x), toChunk(y - 1), toChunk(z)));
    const cell = this.slopeAt(x, y, z);
    return y + (cell ? highestRiseOver(cell, [...low, ...high]) : 0);
  };

  /**
   * Moves whenever a slope under a floor `pileFloor` gave may have changed, or the switch flips, so piles are drawn again
   * then and only then.
   */
  get pileVersion(): number {
    return this.floorChanges;
  }

  /** The solid under the slope in an open cell, for a ray; see `rampRayShape`. */
  readonly rayShapeAt = (x: number, y: number, z: number): RayShape | undefined => {
    const cell = this.slopeAt(x, y, z);
    if (!cell) {
      return undefined;
    }
    let shape = this.shapes.get(cell);
    if (!shape) {
      shape = rampRayShape(cell);
      this.shapes.set(cell, shape);
    }
    return shape;
  };

  // A chunk not loaded gets no field and is kept out of the cache, which only chunk events empty, so a body falling
  // past the loaded world keeps nothing. A chunk of open air holds no ground, so its field is empty without a build.
  private fieldOf(cx: number, cy: number, cz: number): RampField | undefined {
    const key = chunkNumber(cx, cy, cz);
    const known = this.fields.get(key);
    if (known) {
      return known;
    }
    const chunk = this.world.getChunk(cx, cy, cz);
    if (typeof chunk !== 'object') {
      return undefined;
    }
    const field = chunk.uniformId === AIR ? NO_GROUND : this.build(cx, cy, cz);
    this.fields.set(key, field);
    return field;
  }

  private build(cx: number, cy: number, cz: number): RampField {
    const chunks: ChunkRead[] = [];
    for (let dy = 0; dy < ROWS_READ; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          chunks.push(this.world.getChunk(cx + dx, cy + dy, cz + dz));
        }
      }
    }
    const read: RampRead = {
      blocks: this.blocks,
      blockAt: (x, y, z) => {
        const chunk = chunks[toChunk(x) - cx + 1 + 3 * (toChunk(z) - cz + 1 + 3 * (toChunk(y) - cy))];
        return typeof chunk === 'object' ? chunk.get(toLocal(x), toLocal(y), toLocal(z)) : 0;
      },
      hard: playerWork(this.world),
    };
    const origin: Vec3 = [cx * CHUNK, cy * CHUNK, cz * CHUNK];
    return rampField(read, { min: origin, max: [origin[0] + CHUNK, origin[1] + CHUNK, origin[2] + CHUNK] });
  }
}

/** Whether a point, in blocks, lies under the slope in its cell. */
export const underSlope = (slopes: SlopeAt, [x, y, z]: Readonly<Vec3>): boolean => {
  const cell = slopes(Math.floor(x), Math.floor(y), Math.floor(z));
  return cell !== undefined && y < Math.floor(y) + slopeRiseAt(cell, x, z);
};

/** Whether the box from `low` to `high`, in blocks, dips under a slope in any cell it reaches. */
export const boxUnderSlope = (slopes: SlopeAt, low: Readonly<Vec3>, high: Readonly<Vec3>): boolean => {
  for (let y = Math.floor(low[1]); y < Math.ceil(high[1]); y++) {
    for (let z = Math.floor(low[2]); z < Math.ceil(high[2]); z++) {
      for (let x = Math.floor(low[0]); x < Math.ceil(high[0]); x++) {
        const cell = slopes(x, y, z);
        if (!cell) {
          continue;
        }
        const area = [
          Math.max(0, low[0] - x),
          Math.max(0, low[2] - z),
          Math.min(1, high[0] - x),
          Math.min(1, high[2] - z),
        ] as const;
        if (low[1] < y + highestRiseOver(cell, area)) {
          return true;
        }
      }
    }
  }
  return false;
};

/** Ray cells that meet slopes in the open cells `cells` leaves clear. */
export const slopeRays =
  (cells: RayAt, ground: RampGround): RayAt =>
  (x, y, z) =>
    cells(x, y, z) || (ground.rayShapeAt(x, y, z) ?? false);
