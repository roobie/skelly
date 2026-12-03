import { CHUNK, toChunk, toLocal, type Vec3 } from './coords.ts';
import {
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

/** What the ground reads of a world: its chunks, and the player's work that keeps edges hard. */
export type RampWorld = ChunkSource & Pick<World, 'support' | 'dug'>;

/** A chunk's field and the marks it was built under. */
interface ChunkGround {
  readonly field: RampField;
  readonly marks: number;
}

/** Exact numeric key for chunk coordinates within ±2^16 of the origin. */
const keyOf = (cx: number, cy: number, cz: number): number =>
  ((cx + 65_536) * 131_072 + (cy + 65_536)) * 131_072 + (cz + 65_536);

/** Block id 0 is air in every registry. */
const AIR = 0;

/** Chunk rows a field of ground in one chunk reads: its own and the one above, since a ramp reads two blocks up. */
const ROWS_READ = 2;

/**
 * The one ramp surface every ground query meets: feet, items, shots, sight and picking. One field per chunk of ground,
 * built when a query first reaches it and dropped when a chunk it reads changes, since a slope reads columns as far as
 * `MESH_REACH` around it, within a chunk's neighbours. Player work keeps hard edges; see `playerWork`.
 */
export class RampGround {
  private readonly fields = new Map<number, ChunkGround>();
  private readonly shapes = new WeakMap<RampCell, RayShape>();
  private readonly world: RampWorld;
  private readonly blocks: RampRead['blocks'];

  constructor(world: RampWorld, blocks: RampRead['blocks']) {
    this.world = world;
    this.blocks = blocks;
    world.watchChunks((cx, cy, cz) => {
      for (let dy = 0; dy < ROWS_READ; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            this.fields.delete(keyOf(cx + dx, cy - dy, cz + dz));
          }
        }
      }
    });
  }

  // A chunk of open air, or one not loaded, holds no ground, so it gets no field: a body falling through the sky or
  // past the loaded world builds and keeps nothing.
  readonly slopeAt: SlopeAt = (x, y, z) => {
    const [cx, cy, cz] = [toChunk(x), toChunk(y - 1), toChunk(z)];
    const chunk = this.world.getChunk(cx, cy, cz);
    return typeof chunk === 'object' && chunk.uniformId !== AIR
      ? rampCellAt(this.fieldOf(cx, cy, cz), x, y - 1, z)
      : undefined;
  };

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

  private get marks(): number {
    return this.world.dug.version + this.world.support.placedVersion;
  }

  private fieldOf(cx: number, cy: number, cz: number): RampField {
    const key = keyOf(cx, cy, cz);
    const known = this.fields.get(key);
    if (known && known.marks === this.marks) {
      return known.field;
    }
    const built = { field: this.build(cx, cy, cz), marks: this.marks };
    this.fields.set(key, built);
    return built.field;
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

/** Ray cells that meet slopes in the open cells `cells` leaves clear. */
export const slopeRays =
  (cells: RayAt, ground: RampGround): RayAt =>
  (x, y, z) =>
    cells(x, y, z) || (ground.rayShapeAt(x, y, z) ?? false);
