/**
 * The terrain the simulation has published, as the colliders read it. A car's drive holds until the columns it needs are
 * published, so a read of any other column is a fault rather than ground to guess at.
 */

import type { Registry } from '@skelly/engine/content';
import { CHUNK, NOT_LOADED, type SimulationTerrain } from '@skelly/engine/world';
import type { TerrainSource } from './terrainSurfaces.ts';

export interface TerrainSourceOptions {
  readonly terrain: Pick<SimulationTerrain, 'getBlock' | 'watchChunks'>;
  readonly blocks: Registry['blocks'];
  readonly blockSize: number;
  /** The world's lowest chunk layer. */
  readonly minCy: number;
}

export const simulationTerrainSource = ({
  terrain,
  blocks,
  blockSize,
  minCy,
}: TerrainSourceOptions): TerrainSource => ({
  blockSize,
  minBlockY: minCy * CHUNK,
  blocks,
  blockAt: (x, y, z) => {
    const block = terrain.getBlock(x, y, z);
    if (block === NOT_LOADED) {
      throw new Error(`The car's ground at ${x},${y},${z} is not published`);
    }
    return block;
  },
  // An edit names its cell. A column arriving or leaving names none and changes nothing the colliders have read.
  watch: (changed) =>
    terrain.watchChunks((_cx, _cy, _cz, cell) => {
      if (cell) {
        changed({ min: cell, max: [cell[0] + 1, cell[1] + 1, cell[2] + 1] });
      }
    }),
});
