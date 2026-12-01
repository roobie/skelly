import { CHUNK, toChunk, toLocal, type Vec3 } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { BlockWindow, TerrainSource } from './terrainSurfaces.ts';

type SourceEngine = Pick<DebugHooks['engine'], 'world' | 'registry'> & {
  readonly config: Pick<DebugHooks['engine']['config'], 'scale'>;
};

/**
 * The terrain the render world has generated, so the car drives wherever the ground is drawn, past the ring the
 * simulation publishes around the parked avatar. An ungenerated chunk reads solid, so the car never falls through.
 * An edit re-adds its touched column to the render world, which is what announces it here.
 */
export const sourceOf = (engine: SourceEngine): TerrainSource => {
  const { world, registry, config } = engine;
  const { minCy, maxCy, blockSize } = config.scale;
  const blockWindow = (cx: number, cy: number, cz: number, cell?: Readonly<Vec3>): BlockWindow => {
    const min = cell ?? [cx * CHUNK, cy * CHUNK, cz * CHUNK];
    const size = cell ? 1 : CHUNK;
    return { min, max: [min[0] + size, min[1] + size, min[2] + size] };
  };
  return {
    blockSize,
    minBlockY: minCy * CHUNK,
    solid: (x, y, z) => {
      const cy = toChunk(y);
      if (cy < minCy || cy > maxCy) {
        return false;
      }
      const chunk = world.getChunk(toChunk(x), cy, toChunk(z));
      if (!chunk) {
        return true;
      }
      const block = chunk.get(toLocal(x), toLocal(y), toLocal(z));
      return block !== 0 && registry.blocks[block]!.solid;
    },
    watch: (changed) =>
      world.watchChunks((cx, cy, cz, cell) => {
        changed(blockWindow(cx, cy, cz, cell));
      }),
  };
};
