/** The simulation's published terrain as the vehicle physics reads it. */

import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import { CHUNK, makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { simulationTerrainSource } from '../src/vehicleMotion/terrainSource.ts';
import type { BlockWindow } from '../src/vehicleMotion/terrainSurfaces.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { registry } from './seatBuildFixtures.ts';

const scale = { ...makeScale(0.5), minCy: 0, maxCy: 1 };

const published = () => {
  const terrain = new SimulationTerrain(fixtureTerrain({ scale }));
  const source = simulationTerrainSource({
    terrain,
    blocks: registry.blocks,
    blockSize: scale.blockSize,
    minCy: scale.minCy,
  });
  const changes: BlockWindow[] = [];
  source.watch((changed) => changes.push(changed));
  return { terrain, source, changes };
};

describe('the ground a car reads', () => {
  it('refuses a column that is not published rather than reading it as air', () => {
    const { terrain, source } = published();
    terrain.arrive(0, 0);
    expect(() => source.blockAt(0, 0, 0)).not.toThrow();
    expect(() => source.blockAt(CHUNK, 0, 0)).toThrow();
  });

  it('is told of an edited cell, and not of a column arriving or leaving', () => {
    const { terrain, changes } = published();
    terrain.arrive(0, 0);
    expect(changes).toEqual([]);
    terrain.setBlock(
      3,
      5,
      7,
      registry.blocks.findIndex(({ solid }) => solid),
    );
    expect(changes).toContainEqual({ min: [3, 5, 7], max: [4, 6, 8] });
    const edits = changes.length;
    terrain.unload(0, 0);
    expect(changes).toHaveLength(edits);
  });
});
