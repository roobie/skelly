import { horizontalDistance } from './actorMotion.ts';
import type { Chunk } from './chunk.ts';
import type { Registry } from './content.ts';
import { CHUNK_VOLUME, toChunk, type Vec3 } from './coords.ts';
import { type ChunkSource, NOT_LOADED } from './terrainRead.ts';

/**
 * What the leg search reads of the world, a cell at a time. `footing` is what can hold a leg up: solid, and neither a
 * leg nor the rubble of one. A cell that is not loaded is `undefined`.
 */
export interface LegTerrain {
  readonly kind: (cell: Vec3) => 'leg' | 'footing' | 'other' | undefined;
  /** The damage the cell retains from blows. */
  readonly damage: (cell: Vec3) => number;
  /** False only when no cell of a box is a leg, so a search there need read none; see `chunkLegs`. */
  readonly mayHoldLeg?: (min: Vec3, max: Vec3) => boolean;
}

/**
 * Whether any chunk a box of cells lies in holds a leg block. A search reads thousands of cells and nearly every place a
 * player runs through has no leg near, so each chunk is read through once per change to it instead.
 */
export const chunkLegs = (
  world: Pick<ChunkSource, 'getChunk'>,
  registry: Registry,
): NonNullable<LegTerrain['mayHoldLeg']> => {
  const read = new WeakMap<Chunk, { readonly revision: number; readonly holds: boolean }>();
  const isLeg = (id: number): boolean => registry.blocks[id]?.siegeLeg !== undefined;
  const holds = (chunk: Chunk): boolean => {
    const known = read.get(chunk);
    if (known?.revision === chunk.revision) {
      return known.holds;
    }
    let found = chunk.uniformId !== undefined && isLeg(chunk.uniformId);
    for (let index = 0; chunk.uniformId === undefined && !found && index < CHUNK_VOLUME; index++) {
      found = isLeg(chunk.at(index));
    }
    read.set(chunk, { revision: chunk.revision, holds: found });
    return found;
  };
  return (min, max) => {
    for (let cx = toChunk(min[0]); cx <= toChunk(max[0]); cx++) {
      for (let cy = toChunk(min[1]); cy <= toChunk(max[1]); cy++) {
        for (let cz = toChunk(min[2]); cz <= toChunk(max[2]); cz++) {
          const chunk = world.getChunk(cx, cy, cz);
          if (chunk && chunk !== NOT_LOADED && holds(chunk)) {
            return true;
          }
        }
      }
    }
    return false;
  };
};

/** How far below a noticed place a leg's foot is looked for, which clears a player on the roof of the guard tower. */
const SEARCH_DEPTH_METRES = 8;

/**
 * A leg stands where its column meets footing, so what is left hanging above a broken leg is none. A leg whose cells
 * are not loaded is taken to stand, since nothing can be known to have felled it.
 */
export const legStands = (terrain: LegTerrain, [x, y, z]: Vec3): boolean => {
  const foot = terrain.kind([x, y, z]);
  const below = terrain.kind([x, y - 1, z]);
  return foot === undefined || below === undefined || (foot === 'leg' && below === 'footing');
};

const foundAt = (terrain: LegTerrain, cell: Vec3): boolean =>
  terrain.kind(cell) === 'leg' && terrain.kind([cell[0], cell[1] - 1, cell[2]]) === 'footing';

/** How far to the side of a leg's middle a place is, in metres. */
export const metresBeside = (leg: Vec3, place: Vec3, blockSize: number): number =>
  horizontalDistance([leg[0] + 0.5, leg[1], leg[2] + 0.5], place) * blockSize;

/** Answers are dropped all at once past this many, so a long run over many places holds no more. */
const KEPT_SEARCHES = 256;

/** What one search read, by its outermost cells, and the legs it found there. */
interface Search {
  readonly min: Vec3;
  readonly max: Vec3;
  readonly legs: readonly Vec3[];
}

/**
 * The leg searches of one world. Many members notice their prey in one cell, tick after tick, so an answer is kept for
 * every horde until terrain it read changes; a world that does not report its changes has nothing kept.
 */
export class LegSearches {
  private readonly kept = new Map<string, Search>();
  private readonly terrain: LegTerrain;
  private readonly blockSize: number;
  private readonly keeps: boolean;

  constructor(terrain: LegTerrain, { blockSize, keeps }: { blockSize: number; keeps: boolean }) {
    this.terrain = terrain;
    this.blockSize = blockSize;
    this.keeps = keeps;
  }

  /** Takes the world's report of a changed cell, or of a whole chunk that changed, came or went. */
  changed(cx: number, cy: number, cz: number, cell?: Readonly<Vec3>): void {
    for (const [key, { min, max }] of this.kept) {
      const read = cell
        ? cell.every((at, axis) => at >= min[axis]! && at <= max[axis]!)
        : [cx, cy, cz].every((at, axis) => at >= toChunk(min[axis]!) && at <= toChunk(max[axis]!));
      if (read) {
        this.kept.delete(key);
      }
    }
  }

  /** The standing legs, by their lowest cells, within `metres` sideways of a place at or below it. */
  near(place: Vec3, metres: number): Vec3[] {
    const [x, top, z] = [Math.floor(place[0]), Math.floor(place[1]), Math.floor(place[2])];
    return this.search(`near ${x},${top},${z},${metres}`, () => this.aroundCell([x, top, z], metres)).filter(
      (leg) => metresBeside(leg, place, this.blockSize) <= metres,
    );
  }

  /**
   * The standing legs of the tower a leg belongs to: every one within `metres` of it along each axis, at its foot's
   * height. The cell need not stand any more, so the rest of a tower is found from a leg that has fallen.
   */
  tower([x, y, z]: Vec3, metres: number): readonly Vec3[] {
    return this.search(`tower ${x},${y},${z},${metres}`, () => {
      const span = Math.floor(metres / this.blockSize);
      const legs: Vec3[] = [];
      for (let dx = -span; dx <= span; dx++) {
        for (let dz = -span; dz <= span; dz++) {
          if (foundAt(this.terrain, [x + dx, y, z + dz])) {
            legs.push([x + dx, y, z + dz]);
          }
        }
      }
      return { min: [x - span, y - 1, z - span], max: [x + span, y, z + span], legs };
    });
  }

  private search(key: string, make: () => Search): readonly Vec3[] {
    const kept = this.kept.get(key);
    if (kept) {
      return kept.legs;
    }
    const made = make();
    if (this.keeps) {
      if (this.kept.size >= KEPT_SEARCHES) {
        this.kept.clear();
      }
      this.kept.set(key, made);
    }
    return made.legs;
  }

  /** Every leg that any place in a cell could be within `metres` of, going by its middle. */
  private aroundCell([cx, top, cz]: Vec3, metres: number): Search {
    const radius = metres / this.blockSize;
    const bottom = top - Math.ceil(SEARCH_DEPTH_METRES / this.blockSize);
    const min: Vec3 = [Math.ceil(cx - radius - 0.5), bottom - 1, Math.ceil(cz - radius - 0.5)];
    const max: Vec3 = [Math.floor(cx + radius + 0.5), top, Math.floor(cz + radius + 0.5)];
    const legs: Vec3[] = [];
    if (this.terrain.mayHoldLeg?.(min, max) === false) {
      return { min, max, legs };
    }
    const [minX, , minZ] = min;
    const [maxX, , maxZ] = max;
    for (let x = minX; x <= maxX; x++) {
      for (let z = minZ; z <= maxZ; z++) {
        const nearest: Vec3 = [Math.min(Math.max(x + 0.5, cx), cx + 1), top, Math.min(Math.max(z + 0.5, cz), cz + 1)];
        if (metresBeside([x, top, z], nearest, this.blockSize) > metres) {
          continue;
        }
        for (let y = top; y >= bottom; y--) {
          if (foundAt(this.terrain, [x, y, z])) {
            legs.push([x, y, z]);
            break;
          }
        }
      }
    }
    return { min, max, legs };
  }
}

/** The height a leg's column reaches, above its highest cell. */
export const legTop = (terrain: LegTerrain, [x, y, z]: Vec3): number => {
  let top = y;
  while (terrain.kind([x, top, z]) === 'leg') {
    top += 1;
  }
  return top;
};

/** The leg to strike: the most damaged, then the first by world coordinates, so every horde picks the same one. */
export const pickLeg = (terrain: LegTerrain, legs: readonly Vec3[]): Vec3 | undefined =>
  [...legs].sort((a, b) => terrain.damage(b) - terrain.damage(a) || a[0] - b[0] || a[2] - b[2])[0];
