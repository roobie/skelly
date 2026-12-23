import { CHUNK, toChunk, toLocal, type Vec3 } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { BlockWindow, TerrainSource } from '../../vehicleMotion/terrainSurfaces.ts';

type SourceEngine = Pick<DebugHooks['engine'], 'world' | 'registry'> & {
  readonly config: Pick<DebugHooks['engine']['config'], 'scale'>;
};

/** A fraction of a chunk, so a diagonal look ahead cannot miss one except at its very corner. */
const LOOK_AHEAD_BLOCKS = CHUNK / 4;

interface Point {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

interface Heading {
  readonly x: number;
  readonly z: number;
}

/** A look ahead of `from` along the ground direction `heading`, in metres up to `limitMetres`. */
interface Walk {
  readonly from: Point;
  readonly heading: Heading;
  readonly limitMetres: number;
}

/** How far `walk` goes, in metres, while `has` holds at every block it passes, read in blocks. */
const aheadWhile = (
  blockSize: number,
  { from, heading, limitMetres }: Walk,
  has: (x: number, y: number, z: number) => boolean,
): number => {
  const length = Math.hypot(heading.x, heading.z);
  const [dx, dz] = length > 0 ? [heading.x / length, heading.z / length] : [0, 0];
  for (let ahead = 0; ahead < limitMetres; ahead += LOOK_AHEAD_BLOCKS * blockSize) {
    if (!has((from.x + dx * ahead) / blockSize, from.y / blockSize, (from.z + dz * ahead) / blockSize)) {
      return ahead;
    }
  }
  return limitMetres;
};

/**
 * How far ahead of `from`, along the ground direction `heading`, the render world has generated terrain, in metres up
 * to `limitMetres`: past it the ground reads solid, so a car that outruns streaming meets a wall.
 */
export const generatedAhead = (
  { world, config }: Pick<SourceEngine, 'world' | 'config'>,
  from: Point,
  heading: Heading,
  limitMetres: number,
): number =>
  aheadWhile(config.scale.blockSize, { from, heading, limitMetres }, (x, y, z) =>
    Boolean(world.getChunk(toChunk(Math.floor(x)), toChunk(Math.floor(y)), toChunk(Math.floor(z)))),
  );

/**
 * How far ahead of `from` along `heading` the terrain is meshed and drawn, in metres up to `limitMetres`: past it the
 * player sees void, however far the ground is generated.
 */
export const drawnAhead = (
  { meshes, config }: Pick<DebugHooks['engine'], 'meshes' | 'config'>,
  from: Point,
  heading: Heading,
  limitMetres: number,
): number => aheadWhile(config.scale.blockSize, { from, heading, limitMetres }, (x, _y, z) => meshes.isRevealed(x, z));

/**
 * The terrain the render world has generated, so the car drives wherever the ground is drawn, past the ring the
 * simulation publishes around the player's body. An ungenerated chunk reads as a solid block of its own that raises no
 * ramp, so the car never falls through. An edit re-adds its touched column to the render world, which is what
 * announces it here.
 */
export const sourceOf = (engine: SourceEngine): TerrainSource => {
  const { world, registry, config } = engine;
  const { minCy, maxCy, blockSize } = config.scale;
  const ungenerated = registry.blocks.length;
  const blocks = [...registry.blocks, { solid: true }];
  const blockWindow = (cx: number, cy: number, cz: number, cell?: Readonly<Vec3>): BlockWindow => {
    const min = cell ?? [cx * CHUNK, cy * CHUNK, cz * CHUNK];
    const size = cell ? 1 : CHUNK;
    return { min, max: [min[0] + size, min[1] + size, min[2] + size] };
  };
  // A collider piece reads its blocks a row at a time, so most reads fall in the chunk the last one did; looking that
  // chunk up again by its key was most of what an empty piece cost. Any chunk the world adds or drops moves its version.
  let last: { cx: number; cy: number; cz: number; version: number; chunk: ReturnType<typeof world.getChunk> } = {
    cx: Number.NaN,
    cy: Number.NaN,
    cz: Number.NaN,
    version: Number.NaN,
    chunk: undefined,
  };
  const chunkAt = (cx: number, cy: number, cz: number) => {
    if (cx !== last.cx || cy !== last.cy || cz !== last.cz || world.version !== last.version) {
      last = { cx, cy, cz, version: world.version, chunk: world.getChunk(cx, cy, cz) };
    }
    return last.chunk;
  };
  return {
    blockSize,
    minBlockY: minCy * CHUNK,
    blocks,
    blockAt: (x, y, z) => {
      const cy = toChunk(y);
      if (cy < minCy || cy > maxCy) {
        return 0;
      }
      const chunk = chunkAt(toChunk(x), cy, toChunk(z));
      return chunk ? chunk.get(toLocal(x), toLocal(y), toLocal(z)) : ungenerated;
    },
    watch: (changed) =>
      world.watchChunks((cx, cy, cz, cell) => {
        changed(blockWindow(cx, cy, cz, cell));
      }),
  };
};
